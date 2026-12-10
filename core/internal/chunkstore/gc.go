package chunkstore

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// GarbageCollect walks stored chunks once to plan the sweep, asks approve, then removes each
// planned chunk and every stale temporary upload file whose mtime is older than gracePeriod.
// It does not sync folders: a removal undone by a power cut only restores an unreferenced
// chunk, which the next run deletes again.
func (s *LocalChunkStore) GarbageCollect(ctx context.Context, isReferenced func(hash string) (bool, error), gracePeriod time.Duration, approve func(SweepPlan) error) (int, error) {
	if approve == nil {
		return 0, errors.New("chunkstore: approve check must not be nil")
	}
	if err := checkSweepArgs(ctx, isReferenced, gracePeriod); err != nil {
		return 0, err
	}

	cutoff := time.Now().Add(-gracePeriod)
	plan, candidates, err := s.planSweep(ctx, isReferenced, cutoff)
	if err != nil {
		return 0, err
	}
	if err := approve(plan); err != nil {
		return 0, err
	}

	deleted := 0
	for _, path := range candidates {
		if err := ctx.Err(); err != nil {
			return deleted, err
		}
		removed, err := s.removeIfExpired(path, cutoff)
		if err != nil {
			return deleted, err
		}
		if removed {
			deleted++
		}
	}

	entries, err := os.ReadDir(s.tmpDir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return deleted, fmt.Errorf("chunkstore: read tmp dir: %w", err)
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return deleted, err
		}
		if entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if info.ModTime().Before(cutoff) {
			tmpPath := filepath.Join(s.tmpDir, entry.Name())
			if err := os.Remove(tmpPath); err == nil {
				deleted++
			}
		}
	}

	return deleted, nil
}

// PlanSweep runs only the counting walk of GarbageCollect.
func (s *LocalChunkStore) PlanSweep(ctx context.Context, isReferenced func(hash string) (bool, error), gracePeriod time.Duration) (SweepPlan, error) {
	if err := checkSweepArgs(ctx, isReferenced, gracePeriod); err != nil {
		return SweepPlan{}, err
	}
	plan, _, err := s.planSweep(ctx, isReferenced, time.Now().Add(-gracePeriod))
	return plan, err
}

func checkSweepArgs(ctx context.Context, isReferenced func(hash string) (bool, error), gracePeriod time.Duration) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if isReferenced == nil {
		return errors.New("chunkstore: isReferenced predicate must not be nil")
	}
	if gracePeriod < 0 {
		return errors.New("chunkstore: gracePeriod must not be negative")
	}
	return nil
}

// planSweep counts every stored chunk and collects the paths of unreferenced chunks older
// than cutoff. Every chunk is checked for references, not only expired ones, so the plan
// shows whether the metadata store knows about any chunk at all.
func (s *LocalChunkStore) planSweep(ctx context.Context, isReferenced func(hash string) (bool, error), cutoff time.Time) (SweepPlan, []string, error) {
	var plan SweepPlan
	var candidates []string
	err := filepath.WalkDir(s.chunksDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		hash := d.Name()
		if err := checkHash(hash); err != nil {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		plan.TotalChunks++

		referenced, err := isReferenced(hash)
		if err != nil {
			return fmt.Errorf("chunkstore: check reference for %s: %w", hash, err)
		}
		if referenced {
			plan.ReferencedChunks++
			return nil
		}
		if info.ModTime().Before(cutoff) {
			plan.DeleteChunks++
			plan.DeleteBytes += info.Size()
			candidates = append(candidates, path)
		}
		return nil
	})
	return plan, candidates, err
}

// removeIfExpired deletes the chunk at path unless its mtime moved past cutoff since the plan.
// The mtime is re-read under the write lock so a concurrent HasChunks or PutChunk lease
// renewal, which every commit makes first, cannot race with os.Remove.
func (s *LocalChunkStore) removeIfExpired(path string, cutoff time.Time) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	info, err := os.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, fmt.Errorf("chunkstore: stat unreferenced chunk %s: %w", filepath.Base(path), err)
	}
	if !info.ModTime().Before(cutoff) {
		return false, nil
	}
	if err := os.Remove(path); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, fmt.Errorf("chunkstore: remove unreferenced chunk %s: %w", filepath.Base(path), err)
	}
	return true, nil
}

// PreviewSweep plans a sweep of s and applies SweepGuard without lifting it, so a refusal
// comes back as the error together with the plan. Nothing is deleted.
func PreviewSweep(ctx context.Context, s ChunkStore, isReferenced func(hash string) (bool, error), gracePeriod time.Duration) (SweepPlan, error) {
	plan, err := s.PlanSweep(ctx, isReferenced, gracePeriod)
	if err != nil {
		return plan, err
	}
	return plan, SweepGuard(false)(plan)
}

// SweepGuard returns the approve check every GC caller passes to GarbageCollect. It refuses a
// sweep that would delete chunks while no chunk is referenced, which is what a wrong mount or a
// partial restore of the metadata folder looks like, and a sweep that would delete more than
// SweepGuardMaxPercent of all chunks once past SweepGuardMinChunks. allowLargeSweep lifts both,
// for an admin who really did delete almost everything.
func SweepGuard(allowLargeSweep bool) func(SweepPlan) error {
	return func(p SweepPlan) error {
		if allowLargeSweep || p.DeleteChunks == 0 {
			return nil
		}
		if p.ReferencedChunks == 0 {
			return fmt.Errorf("%w: %w, so the metadata folder may be empty or missing; would delete %d of %d chunks",
				ErrSweepRefused, ErrNoReferencedChunks, p.DeleteChunks, p.TotalChunks)
		}
		if p.DeleteChunks > SweepGuardMinChunks && p.DeleteChunks*100 > p.TotalChunks*SweepGuardMaxPercent {
			return fmt.Errorf("%w: %w: would delete %d of %d chunks, more than %d%%",
				ErrSweepRefused, ErrSweepTooLarge, p.DeleteChunks, p.TotalChunks, SweepGuardMaxPercent)
		}
		return nil
	}
}
