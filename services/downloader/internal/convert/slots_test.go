package convert

import (
	"context"
	"errors"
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

func TestReleaseGivesTheSlotToOtherJobsBeforeLowPriority(t *testing.T) {
	c := New(1)
	if err := c.acquire(context.Background()); err != nil {
		t.Fatal(err)
	}
	order := make(chan string, 2)
	take := func(name string, ctx context.Context) {
		if err := c.acquire(ctx); err != nil {
			t.Error(err)
			return
		}
		order <- name
		c.release()
	}
	// The low priority conversion waits longest, yet the other one goes first.
	go take("redownload", WithLowPriority(context.Background()))
	waitFor(t, "the re-download to wait", func() bool { return c.Queue().Waiting == 1 })
	go take("request", context.Background())
	waitFor(t, "the request to wait", func() bool { return c.Queue().Waiting == 2 })

	c.release()
	if first, second := <-order, <-order; first != "request" || second != "redownload" {
		t.Errorf("slot order = %s, %s; want request, redownload", first, second)
	}
	if q := c.Queue(); q.Running != 0 || q.Waiting != 0 {
		t.Errorf("Queue() = %+v, want everything released", q)
	}
}

func TestLowPriorityTakesAFreeSlotAtOnce(t *testing.T) {
	c := New(1)
	if err := c.acquire(WithLowPriority(context.Background())); err != nil {
		t.Fatal(err)
	}
	if q := c.Queue(); q.Running != 1 {
		t.Errorf("Queue() = %+v, want the slot taken", q)
	}
}

func TestCancelledWaiterLeavesTheQueue(t *testing.T) {
	c := New(1)
	if err := c.acquire(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error)
	go func() { done <- c.acquire(WithLowPriority(ctx)) }()
	waitFor(t, "the waiter", func() bool { return c.Queue().Waiting == 1 })
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("acquire() = %v, want context.Canceled", err)
	}
	c.release()
	if q := c.Queue(); q.Running != 0 || q.Waiting != 0 {
		t.Errorf("Queue() = %+v, want nothing running or waiting", q)
	}
}
