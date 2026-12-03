// Package tempdisk keeps the downloader's temp files under a disk cap. A job reserves space
// for its source and converted copy before it downloads, and waits while the cap is full. Any
// source, HTTPS or BitTorrent, uses the same cap.
package tempdisk

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrTooLarge marks a file that could never fit under the cap, so waiting would never end.
var ErrTooLarge = errors.New("file is too large for the temp disk cap")

// Disk tracks space reserved under one cap.
type Disk struct {
	mu       sync.Mutex
	capBytes uint64
	used     uint64
	// freed is closed and replaced whenever space is released, waking every waiter.
	freed chan struct{}
}

// New returns a Disk with the given cap in bytes.
func New(capBytes uint64) *Disk {
	return &Disk{capBytes: capBytes, freed: make(chan struct{})}
}

// Used returns the bytes reserved right now.
func (d *Disk) Used() uint64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.used
}

// Space returns an empty reservation for one attempt. Close it when the attempt ends.
func (d *Disk) Space() *Space {
	return &Space{disk: d}
}

func (d *Disk) take(ctx context.Context, n uint64) error {
	if n > d.capBytes {
		return fmt.Errorf("%w: needs %d bytes, cap is %d", ErrTooLarge, n, d.capBytes)
	}
	for {
		d.mu.Lock()
		if d.used+n <= d.capBytes {
			d.used += n
			d.mu.Unlock()
			return nil
		}
		freed := d.freed
		d.mu.Unlock()
		// shortcut: waiters are not queued in order, so a large job can wait behind smaller
		// ones that keep fitting. Fine for a handful of jobs.
		select {
		case <-freed:
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
}

func (d *Disk) give(n uint64) {
	if n == 0 {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.used -= n
	close(d.freed)
	d.freed = make(chan struct{})
}

// Space is one attempt's reservation.
type Space struct {
	disk   *Disk
	mu     sync.Mutex
	source uint64
	copy   uint64
}

// Reserve waits until the source and its converted copy fit under the cap, then holds that
// space. It fails at once when they could never fit. Call it once per attempt, before writing.
func (s *Space) Reserve(ctx context.Context, sourceBytes uint64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.source != 0 || s.copy != 0 {
		return errors.New("space already reserved for this attempt")
	}
	if sourceBytes > s.disk.capBytes {
		return fmt.Errorf("%w: source is %d bytes, cap is %d", ErrTooLarge, sourceBytes, s.disk.capBytes)
	}
	total := sourceBytes * constants.ConversionSpaceFactor
	if err := s.disk.take(ctx, total); err != nil {
		return err
	}
	s.source = sourceBytes
	s.copy = total - sourceBytes
	return nil
}

// ReleaseSource gives back the source's share once its file is deleted after conversion.
func (s *Space) ReleaseSource() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.disk.give(s.source)
	s.source = 0
}

// DetachSource moves the source's share out of this reservation, so Close and ReleaseSource
// keep it held, and returns a func that gives it back. The relay uses it to keep a Play now
// file counted against the cap until the file is deleted, hours after the attempt ends.
func (s *Space) DetachSource() (release func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := s.source
	s.source = 0
	var once sync.Once
	return func() { once.Do(func() { s.disk.give(n) }) }
}

// Close gives back everything still held.
func (s *Space) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.disk.give(s.source + s.copy)
	s.source, s.copy = 0, 0
}

// Sweep deletes everything inside dir, which holds only temp files left by a crash or kill.
func Sweep(dir string) error {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var errs []error
	for _, e := range entries {
		errs = append(errs, os.RemoveAll(filepath.Join(dir, e.Name())))
	}
	return errors.Join(errs...)
}
