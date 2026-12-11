// Package tempdisk keeps the downloader's temp files from filling the scratch disk. A job
// reserves space for its source and converted copy before it downloads, and waits until the
// disk's free space, less the floor and what running jobs have yet to write, can hold it.
// Any source, HTTPS or BitTorrent, draws on the same disk.
package tempdisk

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrTooLarge marks a file that could never fit on the disk above the floor, so waiting
// would never end.
var ErrTooLarge = errors.New("file is too large for the scratch disk")

// ErrUnreadable marks a scratch disk whose size and free space could not be read, a problem
// with the machine rather than the file.
var ErrUnreadable = errors.New("could not read the scratch disk's free space")

// Usage is a filesystem's size and the bytes still free on it.
type Usage struct {
	Total, Free uint64
}

// Disk grants reservations against one filesystem's free space.
type Disk struct {
	usage   func() (Usage, error)
	floor   uint64
	recheck time.Duration

	mu    sync.Mutex
	holds map[*hold]struct{}
	// freed is closed and replaced whenever a reservation is given back, waking every waiter.
	freed chan struct{}
}

// hold is reserved space and a way to measure how much of it is already on disk.
type hold struct {
	bytes   uint64
	written func() uint64
}

// unwritten is the part of the hold free space does not show yet.
func (h *hold) unwritten() uint64 {
	return h.bytes - min(h.bytes, h.written())
}

// New returns a Disk for the filesystem holding dir, which always keeps floor bytes free.
func New(dir string, floor uint64) *Disk {
	return NewWithUsage(func() (Usage, error) { return statfs(dir) }, floor)
}

// NewWithUsage returns a Disk that reads its size and free space from usage, so tests can
// fake a disk.
func NewWithUsage(usage func() (Usage, error), floor uint64) *Disk {
	return &Disk{
		usage: usage, floor: floor, recheck: constants.ScratchRecheckInterval,
		holds: map[*hold]struct{}{}, freed: make(chan struct{}),
	}
}

// Space returns an empty reservation for one attempt, whose source is fetched into srcDir.
// Close it when the attempt ends.
func (d *Disk) Space(srcDir string, log *slog.Logger) *Space {
	return &Space{disk: d, srcDir: srcDir, log: log}
}

// Status is the disk's size and free space, what running reservations have yet to write, and
// the floor it always keeps free.
type Status struct {
	Usage
	Unwritten, Floor uint64
}

// Status reads the disk now.
func (d *Disk) Status() (Status, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	u, err := d.usage()
	if err != nil {
		return Status{}, fmt.Errorf("%w: %w", ErrUnreadable, err)
	}
	return Status{Usage: u, Unwritten: d.unwritten(), Floor: d.floor}, nil
}

// unwritten sums what running reservations have yet to write. Callers hold d.mu.
func (d *Disk) unwritten() uint64 {
	var n uint64
	for h := range d.holds {
		n += h.unwritten()
	}
	return n
}

// drop removes holds and wakes every waiter. Callers hold d.mu.
func (d *Disk) drop(holds ...*hold) {
	for _, h := range holds {
		delete(d.holds, h)
	}
	close(d.freed)
	d.freed = make(chan struct{})
}

// Space is one attempt's reservation. Its fields other than fetched are guarded by disk.mu.
type Space struct {
	disk   *Disk
	srcDir string
	log    *slog.Logger
	// fetched is the source bytes the fetch reports on disk, which for a torrent are written
	// outside srcDir until the download ends.
	fetched atomic.Uint64
	source  *hold
	copy    *hold
	// extra holds room for copies written after conversion while the source stays on disk.
	extra *hold
	// detached is the size of the source share DetachSource moved out, still on disk.
	detached uint64
	copyDir  string
}

// Reserve waits until the source and its converted copy fit in the disk's free space, then
// holds that space. It fails at once when they could never fit. Call it once per attempt,
// before writing.
func (s *Space) Reserve(ctx context.Context, sourceBytes uint64) error {
	if sourceBytes > math.MaxUint64/constants.ConversionSpaceFactor {
		return fmt.Errorf("%w: source is %d bytes", ErrTooLarge, sourceBytes)
	}
	need := sourceBytes * constants.ConversionSpaceFactor
	skip := func() (bool, error) {
		if s.source != nil || s.copy != nil {
			return true, errors.New("space already reserved for this attempt")
		}
		return false, nil
	}
	return s.wait(ctx, need, 0, skip, func() {
		s.source = &hold{bytes: sourceBytes, written: s.sourceWritten}
		s.copy = &hold{bytes: need - sourceBytes, written: s.copyWritten}
		s.disk.holds[s.source] = struct{}{}
		s.disk.holds[s.copy] = struct{}{}
	})
}

// ReserveCopies waits for room for n more bytes of copies written after conversion, such as
// HLS, when the source stays on disk for the relay. A source whose folder was deleted leaves
// its share for them, so then it returns at once. Call it after SourceDeleted. It fails at
// once when n and what the attempt already holds could never fit, since the kept source and
// converted copy stay on disk while it waits.
func (s *Space) ReserveCopies(ctx context.Context, n uint64) error {
	s.disk.mu.Lock()
	var own uint64
	if s.copy != nil {
		own = s.copy.bytes + s.detached
	}
	s.disk.mu.Unlock()
	skip := func() (bool, error) {
		return s.source != nil || s.copy == nil || s.extra != nil, nil
	}
	return s.wait(ctx, n, own, skip, func() {
		copyBytes := s.copy.bytes
		s.extra = &hold{bytes: n, written: func() uint64 { return subFloor(s.copyWritten(), copyBytes) }}
		s.disk.holds[s.extra] = struct{}{}
	})
}

// wait loops until need bytes fit above the floor and what running reservations have yet to
// write, then calls grant to take them. Each pass first asks skip whether to stop early. Both
// run with disk.mu held. It fails at once when need, with the held bytes that stay on disk
// meanwhile, could never fit.
func (s *Space) wait(ctx context.Context, need, held uint64, skip func() (bool, error), grant func()) error {
	d := s.disk
	waiting := false
	for {
		d.mu.Lock()
		if done, err := skip(); done {
			d.mu.Unlock()
			return err
		}
		u, err := d.usage()
		if err != nil {
			d.mu.Unlock()
			return fmt.Errorf("%w: %w", ErrUnreadable, err)
		}
		if u.Total < d.floor || need > subFloor(u.Total-d.floor, held) {
			d.mu.Unlock()
			return fmt.Errorf("%w: needs %d bytes beside %d held, the disk holds %d and keeps %d free", ErrTooLarge, need, held, u.Total, d.floor)
		}
		unwritten := d.unwritten()
		if need <= subFloor(subFloor(u.Free, d.floor), unwritten) {
			grant()
			d.mu.Unlock()
			return nil
		}
		freed := d.freed
		d.mu.Unlock()
		if !waiting && s.log != nil {
			s.log.Info("waiting for scratch space", "need_bytes", need, "free_bytes", u.Free, "unwritten_bytes", unwritten, "floor_bytes", d.floor)
		}
		waiting = true
		// shortcut: waiters are not queued in order, so a large job can wait behind smaller
		// ones that keep fitting. Fine for a handful of jobs.
		timer := time.NewTimer(d.recheck)
		select {
		case <-freed:
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return context.Cause(ctx)
		}
		timer.Stop()
	}
}

// Wrote records how many source bytes the fetch has written so far.
func (s *Space) Wrote(n uint64) {
	s.fetched.Store(n)
}

// WritingCopy says the converted copy is now written into dir, outside the source folder.
func (s *Space) WritingCopy(dir string) {
	s.disk.mu.Lock()
	defer s.disk.mu.Unlock()
	s.copyDir = dir
}

// SourceDeleted says the source folder is gone while its share is still held, because later
// copies such as HLS take its place on disk. From then on the share counts as written only
// what the job folder holds beyond the copy's share. A detached share keeps counting its
// fetched bytes, since that file lives on outside the folder.
func (s *Space) SourceDeleted() {
	s.disk.mu.Lock()
	defer s.disk.mu.Unlock()
	if s.source == nil || s.copy == nil {
		return
	}
	copyBytes := s.copy.bytes
	s.source.written = func() uint64 { return subFloor(s.copyWritten(), copyBytes) }
}

func (s *Space) sourceWritten() uint64 {
	return max(s.fetched.Load(), allocated(s.srcDir, ""))
}

// copyWritten is called with disk.mu held, which guards copyDir.
func (s *Space) copyWritten() uint64 {
	return allocated(s.copyDir, s.srcDir)
}

// ReleaseSource gives back the source's share once its file is deleted after conversion.
func (s *Space) ReleaseSource() {
	s.disk.mu.Lock()
	defer s.disk.mu.Unlock()
	if s.source != nil {
		s.disk.drop(s.source)
		s.source = nil
	}
}

// DetachSource moves the source's share out of this reservation, so Close and ReleaseSource
// keep it held, and returns a func that gives it back. The relay uses it to keep a Play now
// file's unwritten part counted until the file is deleted, hours after the attempt ends.
func (s *Space) DetachSource() (release func()) {
	s.disk.mu.Lock()
	defer s.disk.mu.Unlock()
	h := s.source
	s.source = nil
	if h == nil {
		return func() {}
	}
	s.detached = h.bytes
	var once sync.Once
	return func() {
		once.Do(func() {
			s.disk.mu.Lock()
			defer s.disk.mu.Unlock()
			s.disk.drop(h)
			s.detached = 0
		})
	}
}

// Close gives back everything still held.
func (s *Space) Close() {
	s.disk.mu.Lock()
	defer s.disk.mu.Unlock()
	if s.source == nil && s.copy == nil && s.extra == nil {
		return
	}
	s.disk.drop(s.source, s.copy, s.extra)
	s.source, s.copy, s.extra = nil, nil, nil
}

// subFloor subtracts b from a, stopping at zero.
func subFloor(a, b uint64) uint64 {
	return a - min(a, b)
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
