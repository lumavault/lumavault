package convert

import (
	"context"
	"slices"
	"time"
)

// lowPriorityKey marks a context whose conversions wait behind every other conversion.
type lowPriorityKey struct{}

// WithLowPriority returns a context whose conversions take a free slot only when no other
// conversion is waiting for one, so re-downloads never hold up jobs viewers wait on.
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

// Queue reads the conversion queue now.
func (c *Converter) Queue() Queue {
	c.mu.Lock()
	defer c.mu.Unlock()
	q := Queue{Running: c.running, Waiting: len(c.waiters)}
	for _, w := range c.waiters {
		q.OldestWait = max(q.OldestWait, time.Since(w.since))
	}
	return q
}

// acquire takes a conversion slot, counting the conversion as waiting while none is free.
func (c *Converter) acquire(ctx context.Context) error {
	c.mu.Lock()
	if c.running < c.size {
		c.running++
		c.mu.Unlock()
		return nil
	}
	w := &slotWaiter{since: time.Now(), low: IsLowPriority(ctx), ready: make(chan struct{})}
	c.waiters = append(c.waiters, w)
	c.mu.Unlock()

	select {
	case <-w.ready:
		return nil
	case <-ctx.Done():
	}
	c.mu.Lock()
	i := slices.Index(c.waiters, w)
	if i >= 0 {
		c.waiters = slices.Delete(c.waiters, i, i+1)
	}
	c.mu.Unlock()
	if i < 0 {
		// release handed this waiter a slot as the context ended, so pass it on.
		c.release()
	}
	return context.Cause(ctx)
}

// release frees a slot, handing it to the longest waiting conversion that is not low priority,
// else to the longest waiting low priority one.
func (c *Converter) release() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.waiters) == 0 {
		c.running--
		return
	}
	i := slices.IndexFunc(c.waiters, func(w *slotWaiter) bool { return !w.low })
	if i < 0 {
		i = 0
	}
	next := c.waiters[i]
	c.waiters = slices.Delete(c.waiters, i, i+1)
	close(next.ready)
}
