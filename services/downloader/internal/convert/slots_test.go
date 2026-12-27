package convert

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// waitFor polls until cond holds, failing the test after a few seconds.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

// lanes names both lanes of c, for tests of rules that hold in each.
func lanes(c *Converter) map[string]*lane {
	return map[string]*lane{"light": &c.light, "heavy": &c.heavy}
}

func TestReleaseGivesTheSlotToOtherJobsBeforeLowPriority(t *testing.T) {
	c := New(1)
	for name, l := range lanes(c) {
		t.Run(name, func(t *testing.T) {
			if err := l.acquire(context.Background()); err != nil {
				t.Fatal(err)
			}
			order := make(chan string, 2)
			take := func(name string, ctx context.Context) {
				if err := l.acquire(ctx); err != nil {
					t.Error(err)
					return
				}
				order <- name
				l.release()
			}
			// The low priority conversion waits longest, yet the other one goes first.
			go take("redownload", WithPriority(context.Background(), PriorityRedownload))
			waitFor(t, "the re-download to wait", func() bool { return c.Queue().Waiting == 1 })
			go take("request", context.Background())
			waitFor(t, "the request to wait", func() bool { return c.Queue().Waiting == 2 })

			l.release()
			if first, second := <-order, <-order; first != "request" || second != "redownload" {
				t.Errorf("slot order = %s, %s; want request, redownload", first, second)
			}
			// Each goroutine reports its turn just before it releases, so the last release may
			// still be under way.
			waitFor(t, "every slot to be released", func() bool { return c.Queue() == Queue{} })
		})
	}
}

func TestTheHeavyLaneServesOriginalsThenNewTitlesCopiesThenTheRest(t *testing.T) {
	c := New(1)
	if err := c.heavy.acquire(context.Background()); err != nil {
		t.Fatal(err)
	}
	order := make(chan Priority, 4)
	// The lowest in line waits longest.
	for i, p := range []Priority{PriorityOtherCopy, PriorityNewCopy, PriorityRedownload, PriorityJob} {
		go func() {
			if err := c.heavy.acquire(WithPriority(context.Background(), p)); err != nil {
				t.Error(err)
			}
			order <- p
			c.heavy.release()
		}()
		waitFor(t, "the conversion to wait", func() bool {
			c.heavy.mu.Lock()
			defer c.heavy.mu.Unlock()
			return len(c.heavy.waiters) == i+1
		})
	}
	// Copies wait for hours as a rule, so only the two originals count.
	if q := c.Queue(); q.Running != 1 || q.Waiting != 2 {
		t.Errorf("Queue() = %+v, want one running and the two originals waiting", q)
	}
	c.heavy.release()
	for _, want := range []Priority{PriorityJob, PriorityRedownload, PriorityNewCopy, PriorityOtherCopy} {
		if got := <-order; got != want {
			t.Errorf("slot went to priority %d, want %d", got, want)
		}
	}
}

func TestACopyConvertsWhileAnEncodeRunsAndASecondEncodeWaits(t *testing.T) {
	stop := filepath.Join(t.TempDir(), "stop")
	// Files named encode hold video that must be encoded, and encoding runs until stop exists.
	fakeTools(t, `pix=yuv420p; case "$*" in *encode*) pix=yuv420p10le;; esac
echo '{"format":{"duration":"10.0"},"streams":[{"index":0,"codec_type":"video","codec_name":"h264","pix_fmt":"'$pix'"},{"index":1,"codec_type":"audio","codec_name":"aac"}]}'`,
		`case "$*" in *libx264*) while [ ! -e '`+stop+`' ]; do sleep 0.02; done;; esac`)
	// The setting raises only the light lane, so a second encode still waits.
	c := New(2)
	convert := func(name string) error {
		_, err := c.Convert(context.Background(), name, filepath.Join(t.TempDir(), "hls"), "")
		return err
	}
	encodes := make(chan error, 2)
	for range 2 {
		go func() { encodes <- convert("encode.mkv") }()
	}
	waitFor(t, "one encode to run and one to wait", func() bool {
		q := c.Queue()
		return q.Running == 1 && q.Waiting == 1
	})
	if err := convert("copy.mkv"); err != nil {
		t.Fatal(err)
	}
	if q := c.Queue(); q.Running != 1 || q.Waiting != 1 {
		t.Errorf("Queue() after the copy = %+v, want one encode still running and one waiting", q)
	}
	if err := os.WriteFile(stop, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := <-encodes; err != nil {
			t.Error(err)
		}
	}
}

func TestOCRTakesALightSlot(t *testing.T) {
	c := New(1)
	if err := c.heavy.acquire(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := c.readPictures(context.Background(), "in.mkv", nil, nil); err != nil {
		t.Fatalf("readPictures() beside an encode = %v, want it to run", err)
	}
	if err := c.light.acquire(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := c.readPictures(ctx, "in.mkv", nil, nil); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("readPictures() beside a copy = %v, want it to wait", err)
	}
}

func TestLowPriorityTakesAFreeSlotAtOnce(t *testing.T) {
	c := New(1)
	if err := c.light.acquire(WithPriority(context.Background(), PriorityRedownload)); err != nil {
		t.Fatal(err)
	}
	if q := c.Queue(); q.Running != 1 {
		t.Errorf("Queue() = %+v, want the slot taken", q)
	}
}

func TestCancelledWaiterLeavesTheQueue(t *testing.T) {
	c := New(1)
	if err := c.light.acquire(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error)
	go func() { done <- c.light.acquire(WithPriority(ctx, PriorityRedownload)) }()
	waitFor(t, "the waiter", func() bool { return c.Queue().Waiting == 1 })
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("acquire() = %v, want context.Canceled", err)
	}
	c.light.release()
	if q := c.Queue(); q.Running != 0 || q.Waiting != 0 {
		t.Errorf("Queue() = %+v, want nothing running or waiting", q)
	}
}
