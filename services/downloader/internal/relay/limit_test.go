package relay

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// limitedRelay returns a relay that allows limit ffmpeg runs and waits wait for a free one.
func limitedRelay(t *testing.T, limit int, wait time.Duration) (*Relay, *fakeClock) {
	t.Helper()
	r, clock := newTestRelay(t)
	r.FFmpegLimit = limit
	r.SlotWait = wait
	return r, clock
}

// runGenerated serves one request through serveGenerated with gen.
func runGenerated(r *Relay, gen generator) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/v1/jobs/"+testJob+"/seg-0.m4s", nil)
	r.serveGenerated(rec, req, "video/iso.segment", gen)
	return rec
}

func TestRequestsPastTheLimitAreRefusedWithoutRunningFFmpeg(t *testing.T) {
	const limit, requests = 2, 5
	r, _ := limitedRelay(t, limit, 50*time.Millisecond)
	var running, peak, started atomic.Int32
	unblock := make(chan struct{})
	gen := func(ctx context.Context) ([]byte, bool, error) {
		started.Add(1)
		n := running.Add(1)
		defer running.Add(-1)
		for {
			p := peak.Load()
			if n <= p || peak.CompareAndSwap(p, n) {
				break
			}
		}
		<-unblock
		return []byte("segment"), true, nil
	}

	codes := make(chan int, requests)
	var wg sync.WaitGroup
	for range requests {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := runGenerated(r, gen)
			if rec.Code == http.StatusServiceUnavailable && rec.Header().Get("Retry-After") != "1" {
				t.Errorf("Retry-After = %q, want 1", rec.Header().Get("Retry-After"))
			}
			codes <- rec.Code
		}()
	}
	// The requests past the limit give up after the wait while the first two still run.
	refused := 0
	for range requests - limit {
		if code := <-codes; code == http.StatusServiceUnavailable {
			refused++
		}
	}
	close(unblock)
	wg.Wait()
	close(codes)
	served := 0
	for code := range codes {
		if code == http.StatusOK {
			served++
		}
	}
	if refused != requests-limit || served != limit {
		t.Errorf("refused %d, served %d; want %d and %d", refused, served, requests-limit, limit)
	}
	if started.Load() != limit || peak.Load() != limit {
		t.Errorf("ffmpeg started %d times, %d at once; want %d", started.Load(), peak.Load(), limit)
	}
}

func TestRequestWaitsForAFreeSlot(t *testing.T) {
	r, _ := limitedRelay(t, 1, 5*time.Second)
	release := r.acquireSlot(context.Background())
	if release == nil {
		t.Fatal("first slot not granted")
	}
	done := make(chan *httptest.ResponseRecorder)
	go func() {
		done <- runGenerated(r, func(context.Context) ([]byte, bool, error) {
			return []byte("segment"), true, nil
		})
	}()
	select {
	case rec := <-done:
		t.Fatalf("request finished with %d while every slot was busy", rec.Code)
	case <-time.After(50 * time.Millisecond):
	}
	release()
	if rec := <-done; rec.Code != http.StatusOK || rec.Body.String() != "segment" {
		t.Fatalf("status = %d, body %q", rec.Code, rec.Body.String())
	}
}

func TestSlotIsFreedWhenThePlayerHangsUp(t *testing.T) {
	r, _ := limitedRelay(t, 1, time.Minute)
	release := r.acquireSlot(context.Background())
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := r.acquireSlot(ctx); got != nil {
		t.Fatal("slot granted to a request whose player hung up")
	}
	release()
	if got := r.acquireSlot(context.Background()); got == nil {
		t.Fatal("slot not reusable after release")
	}
}

func TestBusyRelayRefusesHLSParts(t *testing.T) {
	r, clock := limitedRelay(t, 1, 10*time.Millisecond)
	m := newFakeMedia(t, []byte("video bytes"), 11)
	serve(r, m)
	r.mu.Lock()
	r.jobs[testJob].hls = &hlsState{
		indexed:  true,
		segments: []segment{{Start: 0, End: 6 * time.Second}},
		probe:    probeInfo{subtitles: []subtitleStream{{index: 2}}},
		localURL: "http://127.0.0.1:1/unused",
	}
	r.mu.Unlock()
	release := r.acquireSlot(context.Background())
	defer release()

	tok := validToken(t, clock, testJob)
	for _, name := range []string{"init.mp4", "seg-0.m4s", "subs-0-0.vtt"} {
		rec := get(t, r, "/v1/jobs/"+testJob+"/"+name+"?token="+tok, nil)
		if rec.Code != http.StatusServiceUnavailable {
			t.Errorf("%s status = %d, want 503", name, rec.Code)
		}
	}
}
