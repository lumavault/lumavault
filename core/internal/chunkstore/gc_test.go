package chunkstore

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"
)

// putExpiredChunks stores n distinct chunks backdated past a 24h grace and returns their hashes.
func putExpiredChunks(t *testing.T, store *LocalChunkStore, prefix string, n int) []string {
	t.Helper()
	ctx := context.Background()
	old := time.Now().Add(-25 * time.Hour)
	hashes := make([]string, n)
	for i := range n {
		payload := fmt.Appendf(nil, "%s-%d", prefix, i)
		hash := sha256Hex(payload)
		if _, err := store.PutChunk(ctx, hash, bytes.NewReader(payload)); err != nil {
			t.Fatalf("PutChunk failed: %v", err)
		}
		if err := os.Chtimes(store.chunkPath(hash), old, old); err != nil {
			t.Fatalf("Chtimes failed: %v", err)
		}
		hashes[i] = hash
	}
	return hashes
}

// countChunks counts which hashes are still on disk without renewing their GC lease.
func countChunks(t *testing.T, store *LocalChunkStore, hashes []string) int {
	t.Helper()
	n := 0
	for _, h := range hashes {
		if _, err := os.Stat(store.chunkPath(h)); err == nil {
			n++
		}
	}
	return n
}

func referencedSet(hashes []string) func(string) (bool, error) {
	set := make(map[string]bool, len(hashes))
	for _, h := range hashes {
		set[h] = true
	}
	return func(h string) (bool, error) { return set[h], nil }
}

// A wrong mount or partial restore leaves the metadata store empty while chunks remain.
func TestGarbageCollectRefusesWhenNoChunkIsReferenced(t *testing.T) {
	store := newTestStore(t)
	hashes := putExpiredChunks(t, store, "orphan", 3)

	deleted, err := store.GarbageCollect(context.Background(), referencedSet(nil), 24*time.Hour, SweepGuard(false))
	if !errors.Is(err, ErrSweepRefused) || !errors.Is(err, ErrNoReferencedChunks) {
		t.Fatalf("GarbageCollect err = %v, want ErrSweepRefused and ErrNoReferencedChunks", err)
	}
	if deleted != 0 {
		t.Fatalf("GarbageCollect deleted %d, want 0", deleted)
	}
	if got := countChunks(t, store, hashes); got != len(hashes) {
		t.Fatalf("%d of %d chunks left, want all", got, len(hashes))
	}

	deleted, err = store.GarbageCollect(context.Background(), referencedSet(nil), 24*time.Hour, SweepGuard(true))
	if err != nil {
		t.Fatalf("GarbageCollect with override failed: %v", err)
	}
	if deleted != len(hashes) {
		t.Fatalf("GarbageCollect with override deleted %d, want %d", deleted, len(hashes))
	}
}

// A refused sweep leaves stale temp files alone too, so nothing at all is deleted.
func TestGarbageCollectRefusedSweepKeepsTempFiles(t *testing.T) {
	store := newTestStore(t)
	putExpiredChunks(t, store, "orphan", 1)
	stale := store.tmpDir + "/stale.tmp"
	if err := os.WriteFile(stale, []byte("partial"), 0o644); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-25 * time.Hour)
	if err := os.Chtimes(stale, old, old); err != nil {
		t.Fatal(err)
	}

	if _, err := store.GarbageCollect(context.Background(), referencedSet(nil), 24*time.Hour, SweepGuard(false)); !errors.Is(err, ErrSweepRefused) {
		t.Fatalf("GarbageCollect err = %v, want ErrSweepRefused", err)
	}
	if _, err := os.Stat(stale); err != nil {
		t.Fatalf("stale temp file removed by refused sweep: %v", err)
	}
}

// Fresh chunks with no manifest yet are uploads in flight, not a missing metadata folder.
func TestGarbageCollectAllowsEmptyMetadataWhenNothingExpired(t *testing.T) {
	store := newTestStore(t)
	payload := []byte("in-flight")
	if _, err := store.PutChunk(context.Background(), sha256Hex(payload), bytes.NewReader(payload)); err != nil {
		t.Fatal(err)
	}
	deleted, err := store.GarbageCollect(context.Background(), referencedSet(nil), 24*time.Hour, SweepGuard(false))
	if err != nil || deleted != 0 {
		t.Fatalf("GarbageCollect = (%d, %v), want (0, nil)", deleted, err)
	}
}

func TestGarbageCollectLargeShareGuard(t *testing.T) {
	over := SweepGuardMinChunks + 1

	t.Run("refuses more than half once past the minimum", func(t *testing.T) {
		store := newTestStore(t)
		kept := putExpiredChunks(t, store, "kept", over-1)
		gone := putExpiredChunks(t, store, "gone", over)

		deleted, err := store.GarbageCollect(context.Background(), referencedSet(kept), 24*time.Hour, SweepGuard(false))
		if !errors.Is(err, ErrSweepRefused) || !errors.Is(err, ErrSweepTooLarge) {
			t.Fatalf("GarbageCollect err = %v, want ErrSweepRefused and ErrSweepTooLarge", err)
		}
		if deleted != 0 || countChunks(t, store, gone) != len(gone) {
			t.Fatalf("refused sweep deleted chunks")
		}

		deleted, err = store.GarbageCollect(context.Background(), referencedSet(kept), 24*time.Hour, SweepGuard(true))
		if err != nil {
			t.Fatalf("GarbageCollect with override failed: %v", err)
		}
		if deleted != len(gone) || countChunks(t, store, kept) != len(kept) {
			t.Fatalf("override deleted %d, want %d and every referenced chunk kept", deleted, len(gone))
		}
	})

	t.Run("allows exactly half", func(t *testing.T) {
		store := newTestStore(t)
		kept := putExpiredChunks(t, store, "kept", over)
		putExpiredChunks(t, store, "gone", over)

		deleted, err := store.GarbageCollect(context.Background(), referencedSet(kept), 24*time.Hour, SweepGuard(false))
		if err != nil || deleted != over {
			t.Fatalf("GarbageCollect = (%d, %v), want (%d, nil)", deleted, err, over)
		}
	})

	t.Run("allows a large share at or below the minimum count", func(t *testing.T) {
		store := newTestStore(t)
		kept := putExpiredChunks(t, store, "kept", 1)
		putExpiredChunks(t, store, "gone", SweepGuardMinChunks)

		deleted, err := store.GarbageCollect(context.Background(), referencedSet(kept), 24*time.Hour, SweepGuard(false))
		if err != nil || deleted != SweepGuardMinChunks {
			t.Fatalf("GarbageCollect = (%d, %v), want (%d, nil)", deleted, err, SweepGuardMinChunks)
		}
	})
}

func TestPlanSweepMatchesGarbageCollectPlan(t *testing.T) {
	store := newTestStore(t)
	kept := putExpiredChunks(t, store, "kept", 2)
	gone := putExpiredChunks(t, store, "gone", 3)
	payload := []byte("fresh")
	if _, err := store.PutChunk(context.Background(), sha256Hex(payload), bytes.NewReader(payload)); err != nil {
		t.Fatal(err)
	}

	// Each "gone-N" payload is 6 bytes.
	want := SweepPlan{TotalChunks: 6, ReferencedChunks: 2, DeleteChunks: 3, DeleteBytes: 18}
	planned, err := store.PlanSweep(context.Background(), referencedSet(kept), 24*time.Hour)
	if err != nil || planned != want {
		t.Fatalf("PlanSweep = (%+v, %v), want (%+v, nil)", planned, err, want)
	}
	if countChunks(t, store, gone) != len(gone) {
		t.Fatal("PlanSweep deleted chunks")
	}

	var got SweepPlan
	if _, err := store.GarbageCollect(context.Background(), referencedSet(kept), 24*time.Hour, func(p SweepPlan) error {
		got = p
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("plan = %+v, want %+v", got, want)
	}
}
