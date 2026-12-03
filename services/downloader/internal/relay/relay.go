// Package relay serves Play now files to the player while the downloader still fetches them.
// Every request needs a relay token for its job, so the relay is never an open proxy. It never
// logs query strings, since they carry the token.
package relay

import (
	"context"
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Media is one job's file as the relay serves it.
type Media interface {
	Name() string
	Size() int64
	// NewReader returns a reader that waits for missing bytes and fetches the part it reads
	// ahead of everything else. Reads stop when ctx ends.
	NewReader(ctx context.Context) io.ReadSeekCloser
	// Ready reports whether the n bytes at off are on disk.
	Ready(off, n int64) bool
	// SetBackground starts or pauses fetching the parts no reader is waiting on.
	SetBackground(on bool)
	// Starved reports whether the file is incomplete and no peer is connected to send it.
	Starved() bool
	// Close stops fetching, deletes the file, and frees its disk space.
	Close() error
}

// Clock lets tests replace the time.
type Clock interface {
	Now() time.Time
	AfterFunc(d time.Duration, f func()) (stop func() bool)
}

type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }
func (realClock) AfterFunc(d time.Duration, f func()) func() bool {
	return time.AfterFunc(d, f).Stop
}

// Relay serves the files of running and recently ended Play now jobs.
type Relay struct {
	verify *verifier
	clock  Clock
	// PollInterval overrides constants.RelayPollInterval when set, for tests.
	PollInterval time.Duration
	mu           sync.Mutex
	jobs         map[string]*job
}

// job is one Play now job's files: the one it serves, and those offered while candidates race.
type job struct {
	// key names the fetch whose file the job serves, set by Promote.
	key string
	// media is the served file, nil until the promoted fetch offers it.
	media   Media
	pending map[string]Media
	retired bool
	// waits holds when each waiting player read began.
	waits  map[*int]time.Time
	delete func() bool
}

// New returns a Relay that accepts tokens signed with secret. A nil clock uses the real time.
func New(secret []byte, clock Clock) (*Relay, error) {
	if clock == nil {
		clock = realClock{}
	}
	v, err := newVerifier(secret, clock.Now)
	if err != nil {
		return nil, err
	}
	return &Relay{verify: v, clock: clock, jobs: map[string]*job{}}, nil
}

// entry returns the job's entry, adding one. Call with r.mu held.
func (r *Relay) entry(jobID string) *job {
	j := r.jobs[jobID]
	if j == nil {
		j = &job{pending: map[string]Media{}, waits: map[*int]time.Time{}}
		r.jobs[jobID] = j
	}
	return j
}

// Offer hands the relay a Play now file as soon as it starts downloading. key names the fetch,
// such as its folder. The relay owns the file from now on: it serves it once Promote names the
// same key, and deletes it when the job is dropped or retired otherwise.
func (r *Relay) Offer(jobID, key string, m Media) {
	r.mu.Lock()
	j := r.entry(jobID)
	var old Media
	if j.key == key {
		old, j.media = j.media, m
	} else {
		old, j.pending[key] = j.pending[key], m
	}
	r.mu.Unlock()
	if old != nil {
		old.Close()
	}
}

// Promote picks the fetch whose file the job serves: the plain candidate, or a race's winner.
// It may come before or after that fetch's Offer.
func (r *Relay) Promote(jobID, key string) {
	r.mu.Lock()
	j := r.entry(jobID)
	old := j.media
	j.key, j.media = key, j.pending[key]
	delete(j.pending, key)
	r.mu.Unlock()
	if old != nil {
		old.Close()
	}
}

// Withdraw deletes an offered file whose fetch failed, unless the job serves it, in which case
// the worker's Drop or Retire ends it.
func (r *Relay) Withdraw(jobID, key string, m Media) {
	r.mu.Lock()
	j := r.jobs[jobID]
	pending := j != nil && j.pending[key] == m
	if pending {
		delete(j.pending, key)
	}
	r.mu.Unlock()
	if pending {
		m.Close()
	}
}

// Drop deletes all of a job's files now, for a candidate that failed or a job with nothing
// left to try.
func (r *Relay) Drop(jobID string) {
	r.mu.Lock()
	j := r.jobs[jobID]
	delete(r.jobs, jobID)
	r.mu.Unlock()
	if j != nil {
		j.close()
	}
}

// Retire marks a job finished or cancelled. Its served file stops fetching in the background
// but stays served, fetching only what the player asks for, and is deleted after
// constants.RelayKeepAfterJob. Files it never served are deleted now.
func (r *Relay) Retire(jobID string) {
	r.mu.Lock()
	j := r.jobs[jobID]
	if j == nil || j.retired {
		r.mu.Unlock()
		return
	}
	pending := j.pending
	j.pending = map[string]Media{}
	if j.media == nil {
		delete(r.jobs, jobID)
	} else {
		j.retired = true
		j.media.SetBackground(false)
		j.delete = r.clock.AfterFunc(constants.RelayKeepAfterJob, func() {
			r.mu.Lock()
			current := r.jobs[jobID] == j
			if current {
				delete(r.jobs, jobID)
			}
			r.mu.Unlock()
			if current {
				j.media.Close()
			}
		})
	}
	r.mu.Unlock()
	for _, m := range pending {
		m.Close()
	}
}

// Close deletes every file the relay holds, for shutdown.
func (r *Relay) Close() {
	r.mu.Lock()
	jobs := r.jobs
	r.jobs = map[string]*job{}
	r.mu.Unlock()
	for _, j := range jobs {
		j.close()
	}
}

// WaitServable waits until the job serves a file whose start is on disk.
func (r *Relay) WaitServable(ctx context.Context, jobID string) error {
	interval := r.PollInterval
	if interval <= 0 {
		interval = constants.RelayPollInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		if m := r.served(jobID); m != nil && m.Ready(0, min(constants.RelayServableBytes, m.Size())) {
			return nil
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
}

// Stalled reports whether a player read has waited constants.RelayStallAfter for bytes, or
// the served file is incomplete with no peers.
func (r *Relay) Stalled(jobID string) bool {
	r.mu.Lock()
	j := r.jobs[jobID]
	var m Media
	var waitedTooLong bool
	if j != nil {
		m = j.media
		now := r.clock.Now()
		for _, since := range j.waits {
			if now.Sub(since) >= constants.RelayStallAfter {
				waitedTooLong = true
			}
		}
	}
	r.mu.Unlock()
	return m != nil && (waitedTooLong || m.Starved())
}

// served returns the job's served file, nil when it has none.
func (r *Relay) served(jobID string) Media {
	r.mu.Lock()
	defer r.mu.Unlock()
	if j := r.jobs[jobID]; j != nil {
		return j.media
	}
	return nil
}

// beginWait records a player read waiting on missing bytes. The first one pauses other
// fetches for the job, so the waited part gets the whole download.
func (r *Relay) beginWait(j *job, m Media) *int {
	key := new(int)
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(j.waits) == 0 {
		m.SetBackground(false)
	}
	j.waits[key] = r.clock.Now()
	return key
}

// endWait resumes other fetches once no player read waits, unless the job has ended or moved
// to another file.
func (r *Relay) endWait(j *job, m Media, key *int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(j.waits, key)
	if len(j.waits) == 0 && !j.retired && j.media == m {
		m.SetBackground(true)
	}
}

func (j *job) close() {
	if j.delete != nil {
		j.delete()
	}
	if j.media != nil {
		j.media.Close()
	}
	for _, m := range j.pending {
		m.Close()
	}
}

// ServeHTTP answers GET /v1/jobs/<job id>/stream?token=... with the job's file and its byte
// ranges. Anything without a valid token for the job in its path gets 403.
func (r *Relay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	jobID, name, ok := splitPath(req.URL.Path)
	if !ok {
		forbidden(w)
		return
	}
	c, err := r.verify.verify(req.URL.Query().Get(constants.RelayTokenParam))
	if err != nil || c.Job != jobID {
		forbidden(w)
		return
	}
	if req.Method != http.MethodGet && req.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	if name == constants.RelayHLSName {
		// shortcut: HLS arrives with LUM-214.
		http.Error(w, constants.RelayHLSNotReady, http.StatusNotFound)
		return
	}
	r.mu.Lock()
	j := r.jobs[jobID]
	var m Media
	if j != nil {
		m = j.media
	}
	r.mu.Unlock()
	if m == nil {
		http.NotFound(w, req)
		return
	}
	rd := &trackedReader{r: r, j: j, m: m, rd: m.NewReader(req.Context())}
	defer rd.rd.Close()
	w.Header().Set("Content-Type", contentType(m.Name()))
	// An empty name and a set Content-Type keep ServeContent from reading the start to sniff it.
	http.ServeContent(w, req, "", time.Time{}, rd)
}

// splitPath reads /v1/jobs/<job id>/<name>, where name is the stream or the HLS playlist.
func splitPath(path string) (jobID, name string, ok bool) {
	rest, ok := strings.CutPrefix(path, constants.RelayJobsPrefix)
	if !ok {
		return "", "", false
	}
	jobID, name, ok = strings.Cut(rest, "/")
	if !ok || jobID == "" || (name != constants.RelayStreamName && name != constants.RelayHLSName) {
		return "", "", false
	}
	return jobID, name, true
}

func forbidden(w http.ResponseWriter) {
	http.Error(w, http.StatusText(http.StatusForbidden), http.StatusForbidden)
}

func contentType(name string) string {
	if t := mime.TypeByExtension(strings.ToLower(filepath.Ext(name))); t != "" {
		return t
	}
	return constants.FallbackMimeType
}

// trackedReader records each read that has to wait for bytes, for player-first fetching and
// stall reports.
type trackedReader struct {
	r   *Relay
	j   *job
	m   Media
	rd  io.ReadSeekCloser
	pos int64
}

func (t *trackedReader) Read(b []byte) (int, error) {
	if n := min(int64(len(b)), t.m.Size()-t.pos); n > 0 && !t.m.Ready(t.pos, n) {
		key := t.r.beginWait(t.j, t.m)
		defer t.r.endWait(t.j, t.m, key)
	}
	n, err := t.rd.Read(b)
	t.pos += int64(n)
	return n, err
}

func (t *trackedReader) Seek(off int64, whence int) (int64, error) {
	pos, err := t.rd.Seek(off, whence)
	if err == nil {
		t.pos = pos
	}
	return pos, err
}
