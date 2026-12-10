package worker

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
)

// logLine is one record a recordLog kept.
type logLine struct {
	level slog.Level
	msg   string
	attrs map[string]string
}

// recordLog is a slog handler that keeps every record for a test to inspect.
type recordLog struct {
	mu    sync.Mutex
	lines []logLine
}

func (r *recordLog) Enabled(context.Context, slog.Level) bool { return true }
func (r *recordLog) WithAttrs([]slog.Attr) slog.Handler       { return r }
func (r *recordLog) WithGroup(string) slog.Handler            { return r }

func (r *recordLog) Handle(_ context.Context, rec slog.Record) error {
	line := logLine{level: rec.Level, msg: rec.Message, attrs: map[string]string{}}
	rec.Attrs(func(a slog.Attr) bool {
		line.attrs[a.Key] = a.Value.String()
		return true
	})
	r.mu.Lock()
	r.lines = append(r.lines, line)
	r.mu.Unlock()
	return nil
}

func (r *recordLog) withMsg(msg string) []logLine {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []logLine
	for _, l := range r.lines {
		if l.msg == msg {
			out = append(out, l)
		}
	}
	return out
}

func (r *recordLog) all() []logLine {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]logLine(nil), r.lines...)
}

// fakeClock is a claimProblem clock a test moves by hand.
type fakeClock struct{ t time.Time }

func (c *fakeClock) now() time.Time { return c.t }

func newTestClaimProblem() (*claimProblem, *recordLog, *fakeClock) {
	rec := &recordLog{}
	clock := &fakeClock{t: time.Unix(0, 0)}
	p := newClaimProblem(slog.New(rec), 5*time.Minute)
	p.now = clock.now
	return p, rec, clock
}

var errTestTunnel = fmt.Errorf("%w: tunnel down", errTunnelDown)

func TestHourLongOutageLogsBoundedLines(t *testing.T) {
	p, rec, clock := newTestClaimProblem()
	for range 3600 {
		p.failed(errTestTunnel)
		clock.t = clock.t.Add(time.Second)
	}
	p.ok()

	lines := rec.all()
	// One start, a reminder at each 5 minutes from 5 to 55, and one end.
	if len(lines) != 13 {
		t.Fatalf("got %d log lines, want 13", len(lines))
	}
	first, last := lines[0], lines[len(lines)-1]
	if first.msg != "claim failed" || first.level != slog.LevelWarn || first.attrs["kind"] != "tunnel" {
		t.Errorf("first line = %+v", first)
	}
	reminders := rec.withMsg("claim still failing")
	if len(reminders) != 11 || reminders[0].level != slog.LevelWarn || reminders[0].attrs["for"] != "5m0s" {
		t.Errorf("reminders = %+v", reminders)
	}
	if last.msg != "claims working again" || last.level != slog.LevelInfo || last.attrs["for"] != "1h0m0s" {
		t.Errorf("last line = %+v", last)
	}
}

func TestClaimFailureOfNewKindStartsNewProblem(t *testing.T) {
	p, rec, clock := newTestClaimProblem()
	p.failed(errTestTunnel)
	clock.t = clock.t.Add(90 * time.Second)
	p.failed(connect.NewError(connect.CodeUnauthenticated, "invalid API key"))
	clock.t = clock.t.Add(time.Second)
	p.failed(connect.NewError(connect.CodeUnauthenticated, "invalid API key"))

	lines := rec.all()
	if len(lines) != 3 {
		t.Fatalf("got %d log lines, want 3: %+v", len(lines), lines)
	}
	if lines[1].msg != "claim failure ended" || lines[1].attrs["kind"] != "tunnel" || lines[1].attrs["for"] != "1m30s" {
		t.Errorf("end line = %+v", lines[1])
	}
	if lines[2].msg != "claim failed" || lines[2].attrs["kind"] != "api_unauthenticated" {
		t.Errorf("new start line = %+v", lines[2])
	}
}

func TestClaimSuccessWithoutProblemLogsNothing(t *testing.T) {
	p, rec, _ := newTestClaimProblem()
	p.ok()
	p.ok()
	if n := len(rec.all()); n != 0 {
		t.Errorf("got %d log lines, want 0", n)
	}
}

func TestWorkerLogsTunnelOutageOnce(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	tunnel := &fakeTunnel{}
	tunnel.down.Store(true)
	rec := &recordLog{}
	h := start(t, api, localFetcher{path}, 1, options{tunnel: tunnel, log: slog.New(rec)})

	// The harness polls every 10ms, so this spans many failed claims.
	time.Sleep(200 * time.Millisecond)
	if n := len(rec.withMsg("claim failed")); n != 1 {
		t.Fatalf("logged claim failed %d times, want 1", n)
	}

	tunnel.down.Store(false)
	h.waitDone(t, 1)
	if n := len(rec.withMsg("claims working again")); n != 1 {
		t.Errorf("logged claims working again %d times, want 1", n)
	}
}
