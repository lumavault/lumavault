package relay

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

const (
	testSecret = "relay-test-secret-0123456789abcdef"
	testJob    = "0b6f6c1e-5f1a-4c33-9d8e-2a7b4c5d6e7f"
)

// fakeClock moves only when a test advances it.
type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	timers []*fakeTimer
}

type fakeTimer struct {
	at      time.Time
	f       func()
	stopped bool
}

func newFakeClock() *fakeClock { return &fakeClock{now: time.Unix(1_800_000_000, 0)} }

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) AfterFunc(d time.Duration, f func()) func() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := &fakeTimer{at: c.now.Add(d), f: f}
	c.timers = append(c.timers, t)
	return func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		was := !t.stopped
		t.stopped = true
		return was
	}
}

// advance moves the clock and runs every timer that came due.
func (c *fakeClock) advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	var due []func()
	for _, t := range c.timers {
		if !t.stopped && !t.at.After(c.now) {
			t.stopped = true
			due = append(due, t.f)
		}
	}
	c.mu.Unlock()
	for _, f := range due {
		f()
	}
}

// fakeMedia serves a file from disk. Bytes at or past have are missing: reads of them wait
// until fill is called.
type fakeMedia struct {
	path       string
	data       []byte
	mu         sync.Mutex
	have       int64
	filled     chan struct{}
	background bool
	starved    bool
	closed     bool
}

func newFakeMedia(t *testing.T, data []byte, have int64) *fakeMedia {
	path := filepath.Join(t.TempDir(), "Movie.mp4")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return &fakeMedia{path: path, data: data, have: have, filled: make(chan struct{}), background: true}
}

func (m *fakeMedia) Name() string { return filepath.Base(m.path) }
func (m *fakeMedia) Size() int64  { return int64(len(m.data)) }

func (m *fakeMedia) NewReader(ctx context.Context) io.ReadSeekCloser {
	return &fakeReader{m: m, ctx: ctx, r: bytes.NewReader(m.data)}
}

func (m *fakeMedia) Ready(off, n int64) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return off+n <= m.have
}

func (m *fakeMedia) Completed() int64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.have
}

func (m *fakeMedia) SetBackground(on bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.background = on
}

func (m *fakeMedia) Starved() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.starved
}

func (m *fakeMedia) Close() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closed = true
	return os.Remove(m.path)
}

func (m *fakeMedia) fill() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.have = int64(len(m.data))
	close(m.filled)
}

func (m *fakeMedia) state() (background, closed bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.background, m.closed
}

type fakeReader struct {
	m   *fakeMedia
	ctx context.Context
	r   *bytes.Reader
}

func (f *fakeReader) Read(b []byte) (int, error) {
	pos := f.r.Size() - int64(f.r.Len())
	if !f.m.Ready(pos, 1) {
		select {
		case <-f.m.filled:
		case <-f.ctx.Done():
			return 0, f.ctx.Err()
		}
	}
	return f.r.Read(b)
}

func (f *fakeReader) Seek(off int64, whence int) (int64, error) { return f.r.Seek(off, whence) }
func (f *fakeReader) Close() error                              { return nil }

func token(t *testing.T, c claims) string {
	t.Helper()
	raw, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	body := b64.EncodeToString(raw)
	return constants.RelayTokenPrefix + body + "." + b64.EncodeToString(sign([]byte(testSecret), body))
}

func newTestRelay(t *testing.T) (*Relay, *fakeClock) {
	t.Helper()
	clock := newFakeClock()
	r, err := New([]byte(testSecret), clock)
	if err != nil {
		t.Fatal(err)
	}
	r.PollInterval = time.Millisecond
	t.Cleanup(r.Close)
	return r, clock
}

func validToken(t *testing.T, clock *fakeClock, job string) string {
	return token(t, claims{Kind: "rl", Exp: clock.Now().Add(time.Hour).Unix(), Job: job, User: "user-1"})
}

func get(t *testing.T, h http.Handler, target string, header http.Header) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, target, nil)
	for k, v := range header {
		req.Header[k] = v
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestRelayRefusesRequestsWithoutAValidToken(t *testing.T) {
	r, clock := newTestRelay(t)
	serve(r, newFakeMedia(t, []byte("video bytes"), 11))
	stream := "/v1/jobs/" + testJob + "/stream?token="
	expired := token(t, claims{Kind: "rl", Exp: clock.Now().Add(-time.Minute).Unix(), Job: testJob, User: "user-1"})
	readTicket := token(t, claims{Kind: "rd", Exp: clock.Now().Add(time.Hour).Unix(), Job: testJob, User: "user-1"})
	other := token(t, claims{Kind: "rl", Exp: clock.Now().Add(time.Hour).Unix(), Job: "another-job", User: "user-1"})
	cases := map[string]string{
		"missing token":       stream,
		"expired token":       stream + expired,
		"token for other job": stream + other,
		"not a relay token":   stream + readTicket,
		"garbage token":       stream + "v1.abc.def",
		"hls missing token":   "/v1/jobs/" + testJob + "/index.m3u8",
		"init other job":      "/v1/jobs/" + testJob + "/init.mp4?token=" + other,
		"seg other job":       "/v1/jobs/" + testJob + "/seg-0.m4s?token=" + other,
		"unknown path":        "/v1/jobs/" + testJob + "/other?token=" + validToken(t, clock, testJob),
		"no job in path":      "/v1/jobs//stream?token=" + validToken(t, clock, testJob),
		"outside the relay":   "/https://example.com/?token=" + validToken(t, clock, testJob),
	}
	for name, target := range cases {
		t.Run(name, func(t *testing.T) {
			if rec := get(t, r, target, nil); rec.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403", rec.Code)
			}
		})
	}
}

func TestRelayServesByteRanges(t *testing.T) {
	r, clock := newTestRelay(t)
	data := []byte("0123456789abcdefghij")
	serve(r, newFakeMedia(t, data, int64(len(data))))
	target := "/v1/jobs/" + testJob + "/stream?token=" + validToken(t, clock, testJob)

	rec := get(t, r, target, http.Header{"Range": {"bytes=10-14"}})
	if rec.Code != http.StatusPartialContent || rec.Body.String() != "abcde" {
		t.Fatalf("range: %d %q", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Range"); got != "bytes 10-14/20" {
		t.Errorf("Content-Range = %q", got)
	}
	if got := rec.Header().Get("Content-Type"); got != "video/mp4" {
		t.Errorf("Content-Type = %q", got)
	}
	if rec := get(t, r, target, nil); rec.Code != http.StatusOK || rec.Body.String() != string(data) {
		t.Fatalf("whole file: %d %q", rec.Code, rec.Body.String())
	}
}

func TestRelayAnswersHLSAndUnknownJobsWithNotFound(t *testing.T) {
	r, clock := newTestRelay(t)
	hls := "/v1/jobs/" + testJob + "/index.m3u8?token=" + validToken(t, clock, testJob)
	if rec := get(t, r, hls, nil); rec.Code != http.StatusNotFound {
		t.Errorf("HLS status = %d, want 404", rec.Code)
	}
	stream := "/v1/jobs/" + testJob + "/stream?token=" + validToken(t, clock, testJob)
	if rec := get(t, r, stream, nil); rec.Code != http.StatusNotFound {
		t.Errorf("unserved job status = %d, want 404", rec.Code)
	}
}

func TestRetiredJobFileIsDeletedAfterSixHours(t *testing.T) {
	r, clock := newTestRelay(t)
	m := newFakeMedia(t, []byte("finished film"), 13)
	serve(r, m)
	markServed(r, m)
	r.Retire(testJob)

	clock.advance(constants.RelayKeepAfterJob - time.Minute)
	if _, closed := m.state(); closed {
		t.Fatal("file deleted before 6 hours")
	}
	target := "/v1/jobs/" + testJob + "/stream?token=" + validToken(t, clock, testJob)
	if rec := get(t, r, target, nil); rec.Code != http.StatusOK {
		t.Fatalf("status during the keep window = %d, want 200", rec.Code)
	}

	clock.advance(time.Minute)
	if _, closed := m.state(); !closed {
		t.Fatal("file kept past 6 hours")
	}
	if _, err := os.Stat(m.path); !os.IsNotExist(err) {
		t.Fatalf("file still on disk: %v", err)
	}
	target = "/v1/jobs/" + testJob + "/stream?token=" + validToken(t, clock, testJob)
	if rec := get(t, r, target, nil); rec.Code != http.StatusNotFound {
		t.Errorf("status after deletion = %d, want 404", rec.Code)
	}
}

// serve offers m under one key and promotes it, as a plain Play now candidate does.
func serve(r *Relay, m Media) {
	r.Promote(testJob, "source")
	r.Offer(testJob, "source", m)
}

// markServed records m as handed out, as WaitServable does once it reports m servable.
func markServed(r *Relay, m Media) {
	r.mu.Lock()
	j := r.jobs[testJob]
	r.mu.Unlock()
	if !r.markServed(testJob, j, m) {
		panic("m is not the served file")
	}
}

func TestRetireDeletesAFileNeverReportedServable(t *testing.T) {
	r, _ := newTestRelay(t)
	m := newFakeMedia(t, []byte("never served"), 12)
	serve(r, m)
	r.Retire(testJob)
	if _, closed := m.state(); !closed {
		t.Fatal("a file no link was handed out for was kept after the job ended")
	}
}

func TestDropDeletesAtOnceAndServeReplaces(t *testing.T) {
	r, _ := newTestRelay(t)
	first := newFakeMedia(t, []byte("a"), 1)
	second := newFakeMedia(t, []byte("b"), 1)
	serve(r, first)
	serve(r, second)
	if _, closed := first.state(); !closed {
		t.Error("replaced file was not deleted")
	}
	r.Drop(testJob)
	if _, closed := second.state(); !closed {
		t.Error("dropped file was not deleted")
	}
}

func TestRaceServesOnlyTheWinner(t *testing.T) {
	r, clock := newTestRelay(t)
	a := newFakeMedia(t, []byte("racer a"), 7)
	b := newFakeMedia(t, []byte("racer b"), 7)
	c := newFakeMedia(t, []byte("racer c"), 7)
	r.Offer(testJob, "race-0", a)
	r.Offer(testJob, "race-1", b)
	r.Offer(testJob, "race-2", c)
	target := "/v1/jobs/" + testJob + "/stream?token=" + validToken(t, clock, testJob)
	if rec := get(t, r, target, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("served during the race: %d", rec.Code)
	}

	r.Promote(testJob, "race-1")
	markServed(r, b)
	if rec := get(t, r, target, nil); rec.Code != http.StatusOK || rec.Body.String() != "racer b" {
		t.Fatalf("winner: %d %q", rec.Code, rec.Body.String())
	}
	r.Withdraw(testJob, "race-0", a)
	r.Withdraw(testJob, "race-1", b)
	if _, closed := a.state(); !closed {
		t.Error("a failed loser was kept")
	}
	if _, closed := b.state(); closed {
		t.Error("withdrawing the served file deleted it")
	}

	r.Retire(testJob)
	if _, closed := c.state(); !closed {
		t.Error("an unserved file was kept after the job ended")
	}
	if _, closed := b.state(); closed {
		t.Error("the served file was deleted at once")
	}
}

func TestWaitingPlayerPausesBackgroundAndReportsStall(t *testing.T) {
	r, clock := newTestRelay(t)
	data := bytes.Repeat([]byte("x"), 100)
	m := newFakeMedia(t, data, 10)
	serve(r, m)
	target := "/v1/jobs/" + testJob + "/stream?token=" + validToken(t, clock, testJob)

	done := make(chan *httptest.ResponseRecorder)
	go func() { done <- get(t, r, target, http.Header{"Range": {"bytes=50-59"}}) }()
	deadline := time.Now().Add(5 * time.Second)
	for background, _ := m.state(); background; background, _ = m.state() {
		if time.Now().After(deadline) {
			t.Fatal("background fetching never paused for the waiting player")
		}
		time.Sleep(time.Millisecond)
	}
	if r.Stalled(testJob) {
		t.Fatal("stalled before 10 seconds")
	}
	clock.advance(constants.RelayStallAfter)
	if !r.Stalled(testJob) {
		t.Fatal("not stalled after the player waited 10 seconds")
	}

	m.fill()
	if rec := <-done; rec.Code != http.StatusPartialContent || rec.Body.Len() != 10 {
		t.Fatalf("status %d, %d bytes", rec.Code, rec.Body.Len())
	}
	if background, _ := m.state(); !background {
		t.Error("background fetching did not resume once the player was fed")
	}
	if r.Stalled(testJob) {
		t.Error("still stalled after the bytes arrived")
	}
}

func TestStalledWhenStarvedOfPeers(t *testing.T) {
	r, _ := newTestRelay(t)
	m := newFakeMedia(t, []byte("abc"), 0)
	serve(r, m)
	if r.Stalled(testJob) || r.Stalled("not-served") {
		t.Fatal("stalled with peers")
	}
	m.starved = true
	if !r.Stalled(testJob) {
		t.Fatal("not stalled with no peers")
	}
}

func TestWaitServableWaitsForTheStart(t *testing.T) {
	r, _ := newTestRelay(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := r.WaitServable(ctx, testJob, "", false, false); err == nil {
		t.Fatal("servable with no file")
	}
	smallMP4 := makeTestVideo(t, "small.mp4", 2, "libx264", "yuv420p", "aac", nil)
	bigMP4 := padMP4(smallMP4, 3<<20)
	big := newFakeMedia(t, bigMP4, 1<<20)
	serve(r, big)
	ctx, cancel = context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := r.WaitServable(ctx, testJob, "", false, false); err == nil {
		t.Fatal("servable with only 1 MiB on disk")
	}
	big.fill()
	if format, err := r.WaitServable(context.Background(), testJob, "", false, false); err != nil || format != FormatFile {
		t.Fatalf("format = %v, err = %v; want FormatFile", format, err)
	}
	small := newFakeMedia(t, smallMP4, int64(len(smallMP4)))
	serve(r, small)
	if format, err := r.WaitServable(context.Background(), testJob, "", false, false); err != nil || format != FormatFile {
		t.Fatalf("a file smaller than 2 MiB: format = %v, err = %v", format, err)
	}
}

func TestCandidateReadyChecksHeadAndTail(t *testing.T) {
	r, _ := newTestRelay(t)
	if r.CandidateReady(testJob, "race-0") {
		t.Fatal("ready with no offered file")
	}
	data := make([]byte, 3<<20)
	m := newFakeMedia(t, data, constants.RelayServableBytes)
	r.Offer(testJob, "race-0", m)
	if r.CandidateReady(testJob, "race-0") {
		t.Fatal("ready when tail is still missing")
	}
	m.fill()
	if !r.CandidateReady(testJob, "race-0") {
		t.Fatal("not ready once head and tail are on disk")
	}
}
