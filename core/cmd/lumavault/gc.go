package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/lumavault/lumavault/core/internal/chunkstore"
	"github.com/lumavault/lumavault/core/internal/gateway"
	"github.com/lumavault/lumavault/core/internal/metadata"
)

// errDamagedManifests marks a sweep refused because damaged manifests sit in quarantine.
// Their chunk lists may be unreadable, so any chunk could still be theirs.
var errDamagedManifests = errors.New("damaged manifests are in quarantine")

// gcCoordinator serializes periodic and on-demand chunk GC sweeps so two walks never overlap.
type gcCoordinator struct {
	mu     sync.Mutex
	chunks chunkstore.ChunkStore
	meta   *metadata.LocalMetadataStore
	// disk walks again after each sweep so reported usage drops soon after GC frees space.
	disk *gateway.DiskMeter
}

func newGCCoordinator(chunks chunkstore.ChunkStore, meta *metadata.LocalMetadataStore, disk *gateway.DiskMeter) *gcCoordinator {
	return &gcCoordinator{chunks: chunks, meta: meta, disk: disk}
}

// sweep runs one GC pass. It is refused while any damaged manifest sits in quarantine, and
// allowLargeSweep does not lift that, so an admin must repair or delete the file first.
func (g *gcCoordinator) sweep(ctx context.Context, grace time.Duration, allowLargeSweep bool) (int, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	damaged, err := g.meta.QuarantinedManifests()
	if err != nil {
		return 0, err
	}
	if len(damaged) > 0 {
		// File names only: this text reaches RunGarbageCollection callers.
		return 0, fmt.Errorf("%w: %w: %s; repair each and move it back to the objects folder, or delete it, then GC resumes",
			chunkstore.ErrSweepRefused, errDamagedManifests, strings.Join(damaged, ", "))
	}
	defer g.disk.Refresh()
	isReferenced := func(hash string) (bool, error) {
		return g.meta.IsChunkReferenced(ctx, hash)
	}
	return g.chunks.GarbageCollect(ctx, isReferenced, grace, chunkstore.SweepGuard(allowLargeSweep))
}

// runGC sweeps unreferenced chunks every interval until ctx ends. The first sweep waits a
// full interval. The grace period keeps chunks of in-flight uploads safe before commit.
// Scheduled sweeps never lift the safety guard; only an admin's on-demand run can.
func runGC(ctx context.Context, log *slog.Logger, gc *gcCoordinator, interval, grace time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			deleted, err := gc.sweep(ctx, grace, false)
			if errors.Is(err, errDamagedManifests) {
				log.Warn("gc sweep refused, nothing deleted; chunk GC stays paused while damaged manifests are in quarantine", "quarantine_dir", gc.meta.QuarantineDir(), "reason", err)
				continue
			}
			if errors.Is(err, chunkstore.ErrSweepRefused) {
				log.Warn("gc sweep refused, nothing deleted; check the data folder mounts, then run RunGarbageCollection with allow_large_sweep if the deletions are intended", "reason", err)
				continue
			}
			if err != nil && ctx.Err() == nil {
				log.Warn("gc sweep failed", "err", err, "deleted", deleted)
				continue
			}
			log.Info("gc sweep", "deleted", deleted)
		}
	}
}
