package convert

import (
	"cmp"
	"context"
	"slices"
	"sync"
	"time"
)

// Priority is a conversion's place in its lane: a freed slot goes to the lowest value waiting.
type Priority int

const (
	// PriorityJob is a job a viewer waits on, and any context without a priority.
	PriorityJob Priority = iota
	// PriorityRedownload is a stored title's original made again.
	PriorityRedownload
	// PriorityNewCopy is a new title's quality copies, which run only when no original waits.
	PriorityNewCopy
	// PriorityOtherCopy is every other title's quality copies.
	PriorityOtherCopy
	// PriorityStereo is the stereo fallbacks of stored tracks.
	PriorityStereo
)

// priorityKey carries the Priority of a context made by WithPriority.
type priorityKey struct{}

// WithPriority returns a context whose conversions wait for a slot at priority p.
func WithPriority(ctx context.Context, p Priority) context.Context {
	return context.WithValue(ctx, priorityKey{}, p)
}

// PriorityOf is the priority ctx's conversions wait at.
func PriorityOf(ctx context.Context) Priority {
	p, _ := ctx.Value(priorityKey{}).(Priority)
	return p
}

// slotWaiter is one conversion waiting for a slot. release hands a freed slot straight to a
// waiter by closing ready, so a slot never sits free while someone waits.
type slotWaiter struct {
	since    time.Time
	priority Priority
	ready    chan struct{}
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
// waiting longest has waited. A copy counts while it runs but not while it waits, since the caller
// knows how many titles wait for theirs, and hours of waiting are normal for them.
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
	q := Queue{Running: l.running}
	for _, w := range l.waiters {
		if w.priority >= PriorityNewCopy {
			continue
		}
		q.Waiting++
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
	w := &slotWaiter{since: time.Now(), priority: PriorityOf(ctx), ready: make(chan struct{})}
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

// release frees a slot, handing it to the conversion with the lowest priority value, and among
// equals to the one that has waited longest.
func (l *lane) release() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.waiters) == 0 {
		l.running--
		return
	}
	next := slices.MinFunc(l.waiters, func(a, b *slotWaiter) int { return cmp.Compare(a.priority, b.priority) })
	l.waiters = slices.DeleteFunc(l.waiters, func(w *slotWaiter) bool { return w == next })
	close(next.ready)
}
