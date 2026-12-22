package convert

import (
	"context"
	"slices"
	"sync"
	"time"
)

// lowPriorityKey marks a context whose conversions wait behind every other one in their lane.
type lowPriorityKey struct{}

// WithLowPriority returns a context whose conversions take a free slot only when no other
// conversion is waiting in the same lane, so re-downloads never hold up jobs viewers wait on.
func WithLowPriority(ctx context.Context) context.Context {
	return context.WithValue(ctx, lowPriorityKey{}, true)
}

// IsLowPriority reports whether ctx was made by WithLowPriority.
func IsLowPriority(ctx context.Context) bool {
	low, _ := ctx.Value(lowPriorityKey{}).(bool)
	return low
}

// slotWaiter is one conversion waiting for a slot. release hands a freed slot straight to a
// waiter by closing ready, so a slot never sits free while someone waits.
type slotWaiter struct {
	since time.Time
	low   bool
	ready chan struct{}
}

// lane is a set of conversion slots with its own queue.
type lane struct {
	size int

	mu      sync.Mutex
	running int
	// waiters holds the conversions waiting for a slot, longest waiting first.
	waiters []*slotWaiter
}

// laneFor picks the lane for a conversion of the video stream v.
func (c *Converter) laneFor(v Stream) *lane {
	if CanCopyVideo(v) {
		return &c.light
	}
	return &c.heavy
}

// Queue is how many conversions run and wait for a slot across both lanes, and how long the one
// waiting longest has waited.
type Queue struct {
	Running    int
	Waiting    int
	OldestWait time.Duration
}

// Queue reads the conversion queue of both lanes now.
func (c *Converter) Queue() Queue {
	light, heavy := c.light.queue(), c.heavy.queue()
	return Queue{
		Running:    light.Running + heavy.Running,
		Waiting:    light.Waiting + heavy.Waiting,
		OldestWait: max(light.OldestWait, heavy.OldestWait),
	}
}

func (l *lane) queue() Queue {
	l.mu.Lock()
	defer l.mu.Unlock()
	q := Queue{Running: l.running, Waiting: len(l.waiters)}
	for _, w := range l.waiters {
		q.OldestWait = max(q.OldestWait, time.Since(w.since))
	}
	return q
}

// acquire takes a conversion slot, counting the conversion as waiting while none is free.
func (l *lane) acquire(ctx context.Context) error {
	l.mu.Lock()
	if l.running < l.size {
		l.running++
		l.mu.Unlock()
		return nil
	}
	w := &slotWaiter{since: time.Now(), low: IsLowPriority(ctx), ready: make(chan struct{})}
	l.waiters = append(l.waiters, w)
	l.mu.Unlock()

	select {
	case <-w.ready:
		return nil
	case <-ctx.Done():
	}
	l.mu.Lock()
	i := slices.Index(l.waiters, w)
	if i >= 0 {
		l.waiters = slices.Delete(l.waiters, i, i+1)
	}
	l.mu.Unlock()
	if i < 0 {
		// release handed this waiter a slot as the context ended, so pass it on.
		l.release()
	}
	return context.Cause(ctx)
}

// release frees a slot, handing it to the longest waiting conversion that is not low priority,
// else to the longest waiting low priority one.
func (l *lane) release() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.waiters) == 0 {
		l.running--
		return
	}
	i := slices.IndexFunc(l.waiters, func(w *slotWaiter) bool { return !w.low })
	if i < 0 {
		i = 0
	}
	next := l.waiters[i]
	l.waiters = slices.Delete(l.waiters, i, i+1)
	close(next.ready)
}
