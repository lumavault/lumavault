package tempdisk

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestReserveWaitsUntilSpaceIsFreed(t *testing.T) {
	d := New(100)
	a := d.Space()
	if err := a.Reserve(context.Background(), 40); err != nil {
		t.Fatal(err)
	}
	if d.Used() != 80 {
		t.Fatalf("used = %d, want twice the source", d.Used())
	}

	b := d.Space()
	reserved := make(chan error, 1)
	go func() { reserved <- b.Reserve(context.Background(), 40) }()
	select {
	case err := <-reserved:
		t.Fatalf("second job did not wait: %v", err)
	case <-time.After(50 * time.Millisecond):
	}

	a.ReleaseSource()
	select {
	case err := <-reserved:
		t.Fatalf("second job started with only the source half freed: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	a.Close()
	if err := <-reserved; err != nil {
		t.Fatal(err)
	}
	b.Close()
	if d.Used() != 0 {
		t.Errorf("used = %d after every space closed", d.Used())
	}
}

func TestReserveStopsWhenCancelled(t *testing.T) {
	d := New(10)
	full := d.Space()
	if err := full.Reserve(context.Background(), 5); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if err := d.Space().Reserve(ctx, 1); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v", err)
	}
}

func TestReserveRefusesWhatCanNeverFit(t *testing.T) {
	d := New(100)
	for _, n := range []uint64{51, 1 << 63} {
		if err := d.Space().Reserve(context.Background(), n); !errors.Is(err, ErrTooLarge) {
			t.Errorf("Reserve(%d) = %v, want ErrTooLarge", n, err)
		}
	}
	if d.Used() != 0 {
		t.Errorf("used = %d", d.Used())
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

func TestDetachSourceOutlivesClose(t *testing.T) {
	d := New(100)
	s := d.Space()
	if err := s.Reserve(context.Background(), 30); err != nil {
		t.Fatal(err)
	}
	release := s.DetachSource()
	s.ReleaseSource()
	s.Close()
	if d.Used() != 30 {
		t.Fatalf("used = %d after Close, want the detached source's 30", d.Used())
	}
	release()
	release()
	if d.Used() != 0 {
		t.Fatalf("used = %d after release, want 0", d.Used())
	}
}
