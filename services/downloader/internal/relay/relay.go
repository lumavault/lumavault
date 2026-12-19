// Package relay serves Play now and Wait for quality files to the player while the downloader
// still fetches them.
// Every request needs a relay token for its job, so the relay is never an open proxy. It never
// logs query strings, since they carry the token.
package relay

import (
	"context"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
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
	// Completed returns how many of the file's bytes are on disk.
	Completed() int64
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

// Relay serves the files of running and recently ended Play now and Wait for quality jobs.
type Relay struct {
	verify *verifier
	clock  Clock
	// PollInterval overrides constants.RelayPollInterval when set, for tests.
	PollInterval time.Duration
	// FFmpegLimit caps how many player requests run ffmpeg at once, constants.RelayFFmpegLimit
	// when unset. Set it before serving.
	FFmpegLimit int
	// SlotWait overrides constants.RelaySlotWait when set, for tests.
	SlotWait time.Duration
	mu       sync.Mutex
	jobs     map[string]*job
	// ffmpegSlots holds one value per running ffmpeg, sized from FFmpegLimit on first use.
	ffmpegSlots chan struct{}

	// Internal loopback server so ffprobe and ffmpeg read through trackedReader. Guarded by mu.
	bridgeURL    string
	bridgeServer *http.Server
}

// job is one relay job's files: the one it serves, and those offered while candidates race.
type job struct {
	// key names the fetch whose file the job serves, set by Promote.
	key string
	// media is the served file, nil until the promoted fetch offers it.
	media   Media
	pending map[string]Media
	retired bool
	// probed is the Media instance whose format and hls state were computed.
	probed   Media
	format   Format
	duration time.Duration
	hls      *hlsState
	// served is set once WaitServable reports media servable, so links may have been handed out.
	served bool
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

// Offer hands the relay a Play now or Wait for quality file as soon as it starts downloading.
// key names the fetch, such as its folder. The relay owns the file from now on: it serves it
// once Promote names the same key, and deletes it when the job is dropped or retired otherwise.
func (r *Relay) Offer(jobID, key string, m Media) {
	r.mu.Lock()
	j := r.entry(jobID)
	var old Media
	if j.key == key {
		old, j.media = j.media, m
		j.resetProbe()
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
	j.resetProbe()
	delete(j.pending, key)
	r.mu.Unlock()
	if old != nil {
		old.Close()
	}
}

// CandidateReady reports whether the offered file for jobID under key has both its start and
// tail bytes on disk, so a Play now race can pick it without waiting out the full race window.
func (r *Relay) CandidateReady(jobID, key string) bool {
	r.mu.Lock()
	j := r.jobs[jobID]
	var m Media
	if j != nil {
		if j.key == key {
			m = j.media
		} else {
			m = j.pending[key]
		}
	}
	r.mu.Unlock()
	if m == nil {
		return false
	}
	size := m.Size()
	head := min(constants.RelayServableBytes, size)
	tail := min(constants.RelayServableTailBytes, size)
	return m.Ready(0, head) && m.Ready(size-tail, tail)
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
// constants.RelayKeepAfterJob. Files it never served, such as a Wait for quality file whose
// video needs re-encoding, are deleted now.
func (r *Relay) Retire(jobID string) {
	r.mu.Lock()
	j := r.jobs[jobID]
	if j == nil || j.retired {
		r.mu.Unlock()
		return
	}
	pending := j.pending
	j.pending = map[string]Media{}
	var unserved Media
	if j.media == nil || !j.served {
		delete(r.jobs, jobID)
		unserved = j.media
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
	if unserved != nil {
		unserved.Close()
	}
	for _, m := range pending {
		m.Close()
	}
}

// Close deletes every file the relay holds and stops its internal bridge, for shutdown.
func (r *Relay) Close() {
	r.mu.Lock()
	jobs := r.jobs
	r.jobs = map[string]*job{}
	bridge := r.bridgeServer
	r.bridgeServer = nil
	r.bridgeURL = ""
	r.mu.Unlock()
	if bridge != nil {
		bridge.Close()
	}
	for _, j := range jobs {
		j.close()
	}
}

// localMediaURL returns a loopback HTTP URL for jobID's served file, starting the internal
// bridge on first use.
func (r *Relay) localMediaURL(jobID string) (string, error) {
	r.mu.Lock()
	if r.bridgeURL != "" {
		base := r.bridgeURL
		r.mu.Unlock()
		return base + "/" + jobID, nil
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		r.mu.Unlock()
		return "", fmt.Errorf("start internal relay bridge: %w", err)
	}
	srv := &http.Server{
		Handler:           http.HandlerFunc(r.serveBridge),
		ReadHeaderTimeout: constants.RelayReadHeaderTimeout,
	}
	r.bridgeServer = srv
	r.bridgeURL = "http://" + ln.Addr().String()
	base := r.bridgeURL
	r.mu.Unlock()
	go srv.Serve(ln)
	return base + "/" + jobID, nil
}

// serveBridge serves a job's media to local ffprobe and ffmpeg processes through trackedReader,
// so probes, keyframe index seeks, and segment generation all fetch bytes player-first.
func (r *Relay) serveBridge(w http.ResponseWriter, req *http.Request) {
	jobID := strings.TrimPrefix(req.URL.Path, "/")
	if jobID == "" || strings.Contains(jobID, "/") {
		http.NotFound(w, req)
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
	http.ServeContent(w, req, "", time.Time{}, rd)
}

// WaitServable waits until the job serves a file whose start is on disk, probes the real file,
// and prepares HLS when the browser cannot play it directly or would play an audio track other
// than the one in language. With stayAhead, for Wait for quality, it then also waits until the
// download stays far enough ahead to play to the end without stalling. It returns
// ErrUnsupportedVideo when the video stream needs re-encoding and, with checkAudio,
// ErrWrongAudio when no audio track is in language.
func (r *Relay) WaitServable(ctx context.Context, jobID, language string, checkAudio, stayAhead bool) (Format, error) {
	interval := r.PollInterval
	if interval <= 0 {
		interval = constants.RelayPollInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	var paced Media
	var p pace
	for {
		r.mu.Lock()
		j := r.jobs[jobID]
		var m Media
		if j != nil {
			m = j.media
		}
		r.mu.Unlock()

		if m != nil && stayAhead {
			if m != paced {
				paced, p = m, pace{}
			}
			p.add(r.clock.Now(), m.Completed())
		}
		if m != nil && m.Ready(0, min(constants.RelayServableBytes, m.Size())) {
			format, duration, ok, err := r.probe(ctx, jobID, language, checkAudio, j, m)
			if err != nil {
				return 0, err
			}
			if ok && (!stayAhead || p.staysAhead(m.Size(), duration)) && r.markServed(jobID, j, m) {
				return format, nil
			}
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return 0, context.Cause(ctx)
		}
	}
}

// probe returns the format and duration of the job's file m, probing it on first use and
// picking its audio track in language. With checkAudio, a file with no audio track in language
// fails with ErrWrongAudio. ok is false when the job moved to another file meanwhile.
func (r *Relay) probe(ctx context.Context, jobID, language string, checkAudio bool, j *job, m Media) (format Format, duration time.Duration, ok bool, err error) {
	r.mu.Lock()
	if j.probed == m && j.format != 0 {
		format, duration = j.format, j.duration
		r.mu.Unlock()
		return format, duration, true, nil
	}
	r.mu.Unlock()
	localURL, err := r.localMediaURL(jobID)
	if err != nil {
		return 0, 0, false, err
	}
	info, err := probeURL(ctx, localURL, language)
	// Wrong audio comes before a video the relay cannot serve, so Wait for quality, which
	// stores such a file instead of failing it, still drops it.
	if checkAudio && info.wrongAudio {
		return 0, 0, false, fmt.Errorf("%w: wanted %s", ErrWrongAudio, language)
	}
	if err != nil {
		return 0, 0, false, err
	}
	decided, err := decideFormat(info)
	if err != nil {
		return 0, 0, false, err
	}
	var hls *hlsState
	if decided == FormatHLS {
		hls = r.prepareHLS(ctx, j, m, info, localURL)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.jobs[jobID] != j || j.media != m {
		return 0, 0, false, nil
	}
	j.probed, j.format, j.duration, j.hls = m, decided, info.duration, hls
	return decided, info.duration, true, nil
}

// markServed records that the job's file m may be handed out, unless the job moved on.
func (r *Relay) markServed(jobID string, j *job, m Media) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.jobs[jobID] != j || j.media != m {
		return false
	}
	j.served = true
	return true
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

// resetProbe forgets what was learned about the previous served file.
func (j *job) resetProbe() {
	j.probed, j.format, j.duration, j.hls, j.served = nil, 0, 0, nil, false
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
// ranges, and the HLS playlists, segments, and subtitle fragments named in splitPath for HLS
// jobs.
// Anything without a valid token for the job in its path gets 403.
func (r *Relay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	jobID, name, ok := splitPath(req.URL.Path)
	if !ok {
		forbidden(w)
		return
	}
	rawToken := req.URL.Query().Get(constants.RelayTokenParam)
	c, err := r.verify.verify(rawToken)
	if err != nil || c.Job != jobID {
		forbidden(w)
		return
	}
	if req.Method != http.MethodGet && req.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Access-Control-Allow-Origin", constants.RelayCORSAllowOrigin)

	r.mu.Lock()
	j := r.jobs[jobID]
	var m Media
	var hls *hlsState
	if j != nil {
		m = j.media
		hls = j.hls
	}
	r.mu.Unlock()
	if m == nil {
		http.NotFound(w, req)
		return
	}
	if name == constants.RelayStreamName {
		rd := &trackedReader{r: r, j: j, m: m, rd: m.NewReader(req.Context())}
		defer rd.rd.Close()
		w.Header().Set("Content-Type", contentType(m.Name()))
		// An empty name and a set Content-Type keep ServeContent from reading the start to sniff it.
		http.ServeContent(w, req, "", time.Time{}, rd)
		return
	}
	if hls == nil {
		http.NotFound(w, req)
		return
	}
	r.serveHLS(w, req, m, hls, name, rawToken)
}

func (r *Relay) serveHLS(w http.ResponseWriter, req *http.Request, m Media, hls *hlsState, name, rawToken string) {
	switch name {
	case constants.RelayHLSName:
		writePlaylist(w, req, hls.renderMaster(m, rawToken))
		return
	case constants.RelayHLSVideoPlaylistName:
		writePlaylist(w, req, hls.renderVideoPlaylist(m, rawToken))
		return
	case constants.RelayHLSInitName:
		if data := hls.cachedInit(); data != nil {
			writeMedia(w, req, constants.RelayHLSInitContentType, data)
			return
		}
		r.serveGenerated(w, req, constants.RelayHLSInitContentType, func(ctx context.Context) ([]byte, bool, error) {
			data, err := hls.getInit(ctx, m)
			return data, true, err
		})
		return
	}
	if n, i, playlist, ok := parseSubtitleName(name); ok {
		r.serveSubtitle(w, req, m, hls, n, i, playlist, rawToken)
		return
	}
	segIdx, ok := parseSegmentIndex(name)
	if !ok {
		http.NotFound(w, req)
		return
	}
	r.serveGenerated(w, req, constants.RelayHLSSegmentContentType, func(ctx context.Context) ([]byte, bool, error) {
		return hls.getSegment(ctx, m, segIdx)
	})
}

// serveSubtitle answers subtitle track n's playlist, or its fragment i as WebVTT.
func (r *Relay) serveSubtitle(w http.ResponseWriter, req *http.Request, m Media, hls *hlsState, n, i int, playlist bool, rawToken string) {
	if playlist {
		body, ok := hls.renderSubtitlePlaylist(m, n, rawToken)
		if !ok {
			http.NotFound(w, req)
			return
		}
		writePlaylist(w, req, body)
		return
	}
	r.serveGenerated(w, req, constants.RelayHLSSubtitleContentType, func(ctx context.Context) ([]byte, bool, error) {
		return hls.getSubtitleSegment(ctx, m, n, i)
	})
}

// writePlaylist sends an HLS playlist uncached, since playlists grow while the file downloads.
func writePlaylist(w http.ResponseWriter, req *http.Request, body string) {
	w.Header().Set("Content-Type", constants.RelayHLSPlaylistContentType)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	if req.Method != http.MethodHead {
		_, _ = io.WriteString(w, body)
	}
}

// splitPath reads /v1/jobs/<job id>/<name>, where name is stream, index.m3u8, video.m3u8,
// init.mp4, seg-<n>.m4s, subs-<n>.m3u8, or subs-<n>-<i>.vtt.
func splitPath(path string) (jobID, name string, ok bool) {
	rest, ok := strings.CutPrefix(path, constants.RelayJobsPrefix)
	if !ok {
		return "", "", false
	}
	jobID, name, ok = strings.Cut(rest, "/")
	if !ok || jobID == "" {
		return "", "", false
	}
	switch name {
	case constants.RelayStreamName, constants.RelayHLSName, constants.RelayHLSVideoPlaylistName, constants.RelayHLSInitName:
		return jobID, name, true
	}
	if _, validSeg := parseSegmentIndex(name); validSeg {
		return jobID, name, true
	}
	if _, _, _, validSub := parseSubtitleName(name); validSub {
		return jobID, name, true
	}
	return "", "", false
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
