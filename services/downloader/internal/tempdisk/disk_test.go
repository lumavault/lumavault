package tempdisk

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// fakeDisk is a filesystem whose free space a test sets by hand.
type fakeDisk struct {
	mu          sync.Mutex
	total, free uint64
}

func (f *fakeDisk) usage() (Usage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return Usage{Total: f.total, Free: f.free}, nil
}

func (f *fakeDisk) setFree(n uint64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.free = n
}

func newFake(total, free, floor uint64) (*Disk, *fakeDisk) {
	f := &fakeDisk{total: total, free: free}
	return NewWithUsage(f.usage, floor), f
}

// held sums every reservation's size.
func (d *Disk) held() uint64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	var n uint64
	for h := range d.holds {
		n += h.bytes
	}
	return n
}

func reserveAsync(s *Space, n uint64) <-chan error {
	done := make(chan error, 1)
	go func() { done <- s.Reserve(context.Background(), n) }()
	return done
}

func waits(t *testing.T, reserved <-chan error, why string) {
	t.Helper()
	select {
	case err := <-reserved:
		t.Fatalf("%s, but the reservation returned: %v", why, err)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestTwoJobsCannotTakeTheSameFreeSpace(t *testing.T) {
	d, _ := newFake(1000, 300, 100)
	a := d.Space("", nil)
	if err := a.Reserve(context.Background(), 50); err != nil {
		t.Fatal(err)
	}
	if d.held() != 100 {
		t.Fatalf("held = %d, want twice the source", d.held())
	}

	// 200 free above the floor, 100 of it promised to a, so a second 200 must wait.
	b := d.Space("", nil)
	reserved := reserveAsync(b, 100)
	waits(t, reserved, "free space was already promised")

	a.ReleaseSource()
	waits(t, reserved, "only the source half was freed")
	a.Close()
	if err := <-reserved; err != nil {
		t.Fatal(err)
	}
	b.Close()
	if d.held() != 0 {
		t.Errorf("held = %d after every space closed", d.held())
	}
}

func TestWrittenBytesStopCountingAsPromised(t *testing.T) {
	d, disk := newFake(1000, 300, 100)
	a := d.Space("", nil)
	if err := a.Reserve(context.Background(), 50); err != nil {
		t.Fatal(err)
	}
	// 200 free above the floor, 100 of it promised to a, so b's 120 waits.
	b := d.Space("", nil)
	reserved := reserveAsync(b, 60)
	waits(t, reserved, "a's source is not written yet")

	// a writes its whole source: free space drops by 50 and a's promise shrinks by 50, so the
	// room b sees stays the same and b must keep waiting.
	disk.setFree(250)
	a.Wrote(50)
	d.mu.Lock()
	d.drop()
	d.mu.Unlock()
	waits(t, reserved, "writing a promised byte frees nothing")
	a.Close()
	if err := <-reserved; err != nil {
		t.Fatal(err)
	}
	b.Close()
}

func TestStatusShowsUnwrittenSpace(t *testing.T) {
	d, disk := newFake(1000, 300, 100)
	a := d.Space("", nil)
	if err := a.Reserve(context.Background(), 50); err != nil {
		t.Fatal(err)
	}
	disk.setFree(280)
	a.Wrote(20)
	got, err := d.Status()
	if err != nil {
		t.Fatal(err)
	}
	want := Status{Usage: Usage{Total: 1000, Free: 280}, Unwritten: 80, Floor: 100}
	if got != want {
		t.Errorf("Status() = %+v, want %+v", got, want)
	}
	a.Close()
}

func TestWaitingJobStartsWhenSpaceIsFreedOutsideTheDownloader(t *testing.T) {
	d, disk := newFake(1000, 150, 100)
	d.recheck = 10 * time.Millisecond
	reserved := reserveAsync(d.Space("", nil), 50)
	waits(t, reserved, "only 50 is free above the floor")
	disk.setFree(400)
	select {
	case err := <-reserved:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("the waiting job never saw the freed space")
	}
}

func TestReserveStopsWhenCancelled(t *testing.T) {
	d, _ := newFake(100, 10, 0)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if err := d.Space("", nil).Reserve(ctx, 10); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v", err)
	}
}

func TestReserveReportsAnUnreadableDisk(t *testing.T) {
	d := NewWithUsage(func() (Usage, error) { return Usage{}, os.ErrNotExist }, 0)
	err := d.Space("", nil).Reserve(context.Background(), 1)
	if !errors.Is(err, ErrUnreadable) || !errors.Is(err, os.ErrNotExist) {
		t.Errorf("err = %v, want ErrUnreadable wrapping the cause", err)
	}
}

func TestReserveRefusesWhatCanNeverFit(t *testing.T) {
	// 900 above the floor fits a 450 source and its copy, but not 451, however much is free.
	d, _ := newFake(1000, 1000, 100)
	for _, n := range []uint64{451, 1 << 63} {
		if err := d.Space("", nil).Reserve(context.Background(), n); !errors.Is(err, ErrTooLarge) {
			t.Errorf("Reserve(%d) = %v, want ErrTooLarge", n, err)
		}
	}
	if err := d.Space("", nil).Reserve(context.Background(), 450); err != nil {
		t.Errorf("Reserve(450) = %v, want it to fit", err)
	}
	small, _ := newFake(50, 50, 100)
	if err := small.Space("", nil).Reserve(context.Background(), 1); !errors.Is(err, ErrTooLarge) {
		t.Errorf("disk below its floor: err = %v, want ErrTooLarge", err)
	}
}

func TestDeletedSourceLeavesRoomForLaterCopies(t *testing.T) {
	const size = 64 << 10
	dir := t.TempDir()
	srcDir := filepath.Join(dir, "source")
	writeRandom(t, filepath.Join(srcDir, "movie.mkv"), size)
	unwritten := func(d *Disk) uint64 {
		d.mu.Lock()
		defer d.mu.Unlock()
		return d.unwritten()
	}

	for _, detached := range []bool{false, true} {
		d, _ := newFake(1<<30, 1<<30, 0)
		s := d.Space(srcDir, nil)
		if err := s.Reserve(context.Background(), size); err != nil {
			t.Fatal(err)
		}
		s.Wrote(size)
		if detached {
			s.DetachSource()
		}
		s.WritingCopy(dir)
		// The converted file usually copies the video as is, so it is about the source's size.
		writeRandom(t, filepath.Join(dir, "movie.mp4"), size)
		if err := os.RemoveAll(srcDir); err != nil {
			t.Fatal(err)
		}
		s.SourceDeleted()
		if err := s.ReserveCopies(context.Background(), size); err != nil {
			t.Fatal(err)
		}
		// The HLS copies still to come, about the converted file's size, stay promised: in the
		// deleted source's share, or for a source kept outside the folder, in room of their own.
		const want = size
		if got := unwritten(d); got > want || got+8<<10 < want {
			t.Errorf("detached=%v: unwritten = %d, want about %d", detached, got, want)
		}
		writeRandom(t, filepath.Join(srcDir, "movie.mkv"), size)
	}
}

func writeRandom(t *testing.T, path string, n int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	// Random bytes, since a compressing filesystem stores zeros in almost no blocks.
	data := make([]byte, n)
	_, _ = rand.Read(data)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestReserveCopiesWaitsOnlyForAKeptSource(t *testing.T) {
	// 400 free above the floor. The 100 byte source and its copy take 200 of it.
	d, disk := newFake(1000, 500, 100)
	d.recheck = 10 * time.Millisecond
	kept := d.Space("", nil)
	if err := kept.Reserve(context.Background(), 100); err != nil {
		t.Fatal(err)
	}
	release := kept.DetachSource()
	defer release()
	kept.SourceDeleted()
	// Free space has not moved, so 200 is still promised and a 250 HLS copy must wait.
	reserved := make(chan error, 1)
	go func() { reserved <- kept.ReserveCopies(context.Background(), 250) }()
	waits(t, reserved, "the kept source leaves no room for the HLS copies")
	disk.setFree(600)
	if err := <-reserved; err != nil {
		t.Fatal(err)
	}
	if d.held() != 450 {
		t.Errorf("held = %d, want the source, its copy and the HLS room", d.held())
	}
	kept.Close()
	if d.held() != 100 {
		t.Errorf("held = %d after Close, want only the kept source", d.held())
	}

	// The kept source and converted copy stay on disk while HLS waits, so room for copies that
	// could only fit once they are gone is refused at once instead of waited for forever.
	d, _ = newFake(1000, 1000, 100)
	big := d.Space("", nil)
	if err := big.Reserve(context.Background(), 300); err != nil {
		t.Fatal(err)
	}
	defer big.DetachSource()()
	big.SourceDeleted()
	if err := big.ReserveCopies(context.Background(), 301); !errors.Is(err, ErrTooLarge) {
		t.Errorf("ReserveCopies(301) beside 600 held on 900 = %v, want ErrTooLarge", err)
	}
	if err := big.ReserveCopies(context.Background(), 300); err != nil {
		t.Errorf("ReserveCopies(300) beside 600 held on 900 = %v, want it to fit", err)
	}
	big.Close()

	// A deleted source's share already covers the copies, so nothing waits.
	d, _ = newFake(1000, 300, 100)
	s := d.Space("", nil)
	if err := s.Reserve(context.Background(), 100); err != nil {
		t.Fatal(err)
	}
	s.SourceDeleted()
	if err := s.ReserveCopies(context.Background(), 1000); err != nil {
		t.Errorf("ReserveCopies with the source's share free: %v", err)
	}
	if d.held() != 200 {
		t.Errorf("held = %d, want no extra hold", d.held())
	}
}

func TestDetachSourceOutlivesClose(t *testing.T) {
	d, _ := newFake(1000, 1000, 0)
	s := d.Space("", nil)
	if err := s.Reserve(context.Background(), 30); err != nil {
		t.Fatal(err)
	}
	release := s.DetachSource()
	s.ReleaseSource()
	s.Close()
	if d.held() != 30 {
		t.Fatalf("held = %d after Close, want the detached source's 30", d.held())
	}
	// The kept file is on disk, so free space already shows it and it promises nothing more.
	s.Wrote(30)
	d.mu.Lock()
	unwritten := d.unwritten()
	d.mu.Unlock()
	if unwritten != 0 {
		t.Errorf("unwritten = %d for a fully written kept file, want 0", unwritten)
	}
	release()
	release()
	if d.held() != 0 {
		t.Fatalf("held = %d after release, want 0", d.held())
	}
}

func TestWrittenCountsFilesInTheJobFolder(t *testing.T) {
	dir := t.TempDir()
	srcDir := filepath.Join(dir, "source")
	if err := os.MkdirAll(srcDir, 0o700); err != nil {
		t.Fatal(err)
	}
	writeRandom(t, filepath.Join(srcDir, "movie.mkv"), 64<<10)
	writeRandom(t, filepath.Join(dir, "movie.mp4"), 32<<10)

	d, _ := newFake(1<<30, 1<<30, 0)
	s := d.Space(srcDir, nil)
	if got := s.sourceWritten(); got < 64<<10 || got >= 96<<10 {
		t.Errorf("source written = %d, want the source file alone", got)
	}
	s.Wrote(1 << 20)
	if got := s.sourceWritten(); got != 1<<20 {
		t.Errorf("source written = %d, want the larger fetch count", got)
	}
	d.mu.Lock()
	if got := s.copyWritten(); got != 0 {
		t.Errorf("copy written = %d before conversion, want 0", got)
	}
	d.mu.Unlock()
	s.WritingCopy(dir)
	d.mu.Lock()
	if got := s.copyWritten(); got < 32<<10 || got >= 64<<10 {
		t.Errorf("copy written = %d, want the converted file without the source", got)
	}
	d.mu.Unlock()
}

func TestStatfsReadsTheRealDisk(t *testing.T) {
	u, err := statfs(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if u.Total == 0 || u.Free > u.Total {
		t.Errorf("usage = %+v", u)
	}
}

func TestSweepEmptiesTheFolder(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "job-1", "source"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "job-1", "source", "movie.mkv"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := Sweep(dir); err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Errorf("%d entries left", len(entries))
	}
	if err := Sweep(filepath.Join(dir, "missing")); err != nil {
		t.Errorf("Sweep of a missing folder: %v", err)
	}
}
