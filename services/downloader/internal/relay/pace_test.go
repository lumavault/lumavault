package relay

import (
	"context"
	"sync"
	"testing"
	"time"
)

// firstAhead feeds a pace one sample a second from a source fetching speed bytes a second and
// returns the first second at which the download stays ahead.
func firstAhead(size, speed int64, duration time.Duration) int {
	start := time.Unix(1_800_000_000, 0)
	var p pace
	for s := 0; ; s++ {
		p.add(start.Add(time.Duration(s)*time.Second), min(size, speed*int64(s)))
		if p.staysAhead(size, duration) {
			return s
		}
	}
}

func TestPaceServesOnceTheDownloadStaysAhead(t *testing.T) {
	const mib = 1 << 20
	cases := []struct {
		name     string
		size     int64
		speed    int64
		duration time.Duration
		want     int
	}{
		// 100 s to download a 60 s film: the time left times 1.25 drops under 60 s after 52 s.
		{"slow source", 100 * mib, mib, time.Minute, 53},
		// Fast enough from the start, but the rate is measured over a full 30 s first.
		{"fast source", 50 * mib, mib, 100 * time.Second, 30},
		// Finishing serves at once, even before a full window.
		{"finishes first", 10 * mib, mib, time.Second, 10},
		// An unknown duration waits for the whole file.
		{"unknown duration", 40 * mib, mib, 0, 40},
	}
	for _, c := range cases {
		if got := firstAhead(c.size, c.speed, c.duration); got != c.want {
			t.Errorf("%s: served at %d s, want %d s", c.name, got, c.want)
		}
	}
}

func TestPaceUsesOnlyTheLast30Seconds(t *testing.T) {
	const mib = 1 << 20
	start := time.Unix(1_800_000_000, 0)
	var p pace
	// Fast for 60 s, then nothing for 30 s: the stalled window must not count the early burst.
	for s := 0; s <= 90; s++ {
		p.add(start.Add(time.Duration(s)*time.Second), mib*int64(min(s, 60)))
	}
	if p.staysAhead(100*mib, time.Hour) {
		t.Fatal("ahead with no bytes in the last 30 s")
	}
}

// steppingClock moves one second each time the relay reads it, so each WaitServable poll is
// one second of a source fetching at a set speed.
type steppingClock struct {
	*fakeClock
	mu      sync.Mutex
	elapsed time.Duration
}

func (c *steppingClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.elapsed += time.Second
	return c.fakeClock.Now().Add(c.elapsed)
}

func (c *steppingClock) at() time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.elapsed
}

// pacedMedia claims a size of its own and has speed bytes a second of it on disk.
type pacedMedia struct {
	*fakeMedia
	clock *steppingClock
	size  int64
	speed int64
}

func (m *pacedMedia) Size() int64 { return m.size }

func (m *pacedMedia) Completed() int64 {
	return min(m.size, m.speed*int64(m.clock.at()/time.Second))
}

func (m *pacedMedia) Ready(off, n int64) bool { return off+n <= m.Completed() }

func TestWaitServableForQualityStartsOnceAhead(t *testing.T) {
	clock := &steppingClock{fakeClock: newFakeClock()}
	r, err := New([]byte(testSecret), clock)
	if err != nil {
		t.Fatal(err)
	}
	r.PollInterval = time.Millisecond
	t.Cleanup(r.Close)

	// A 40 s film of 100 MiB at 1 MiB/s: the time left times 1.25 drops under 40 s after 68 s.
	film := makeTestVideo(t, "film.mp4", 40, "libx264", "yuv420p", "aac", nil)
	m := &pacedMedia{fakeMedia: newFakeMedia(t, film, int64(len(film))), clock: clock, size: 100 << 20, speed: 1 << 20}
	serve(r, m)
	format, err := r.WaitServable(context.Background(), testJob, "", false, true)
	if err != nil || format != FormatFile {
		t.Fatalf("format = %v, err = %v; want FormatFile", format, err)
	}
	if got := clock.at(); got != 69*time.Second {
		t.Fatalf("served after %s, want 69s", got)
	}
}
