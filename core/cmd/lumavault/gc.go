package main

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/lumavault/lumavault/core/internal/chunkstore"
	"github.com/lumavault/lumavault/core/internal/gateway"
	"github.com/lumavault/lumavault/core/internal/metadata"
)

// gcCoordinator serializes periodic and on-demand chunk GC sweeps so two walks never overlap.
type gcCoordinator struct {
	mu     sync.Mutex
	chunks chunkstore.ChunkStore
	meta   metadata.MetadataStore
	// disk walks again after each sweep so reported usage drops soon after GC frees space.
	disk *gateway.DiskMeter
}

func newGCCoordinator(chunks chunkstore.ChunkStore, meta metadata.MetadataStore, disk *gateway.DiskMeter) *gcCoordinator {
	return &gcCoordinator{chunks: chunks, meta: meta, disk: disk}
}

func (g *gcCoordinator) sweep(ctx context.Context, grace time.Duration) (int, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	defer g.disk.Refresh()
	isReferenced := func(hash string) (bool, error) {
		return g.meta.IsChunkReferenced(ctx, hash)
	}
	return g.chunks.GarbageCollect(ctx, isReferenced, grace)
}

// runGC sweeps unreferenced chunks every interval until ctx ends. The first sweep waits a
// full interval. The grace period keeps chunks of in-flight uploads safe before commit.
func runGC(ctx context.Context, log *slog.Logger, gc *gcCoordinator, interval, grace time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			deleted, err := gc.sweep(ctx, grace)
			if err != nil && ctx.Err() == nil {
				log.Warn("gc sweep failed", "err", err, "deleted", deleted)
				continue
			}
			log.Info("gc sweep", "deleted", deleted)
		}
	}
}
