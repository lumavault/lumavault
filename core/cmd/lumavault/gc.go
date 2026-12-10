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

// gcCoordinator serializes periodic and on-demand chunk GC sweeps and previews so two walks
// never overlap, and remembers how the last sweep ended.
type gcCoordinator struct {
	mu     sync.Mutex
	chunks chunkstore.ChunkStore
	meta   *metadata.LocalMetadataStore
	// disk walks again after each sweep so reported usage drops soon after GC frees space.
	disk *gateway.DiskMeter
	// ctx bounds on-demand sweeps instead of the request, so they outlive their caller but stop
	// with the process. detached tracks them so shutdown can wait for them to stop.
	ctx      context.Context
	detached sync.WaitGroup

	lastMu  sync.Mutex
	last    gateway.SweepOutcome
	hasLast bool
}

var _ gateway.GarbageCollector = (*gcCoordinator)(nil)

func newGCCoordinator(ctx context.Context, chunks chunkstore.ChunkStore, meta *metadata.LocalMetadataStore, disk *gateway.DiskMeter) *gcCoordinator {
	return &gcCoordinator{ctx: ctx, chunks: chunks, meta: meta, disk: disk}
}

// Sweep runs one on-demand sweep that keeps going if the caller stops waiting. A later call
// waits behind it on the GC lock.
func (g *gcCoordinator) Sweep(ctx context.Context, grace time.Duration, allowLargeSweep bool) (int, error) {
	type result struct {
		deleted int
		err     error
	}
	// After shutdown starts, detached.Go would race the Wait in wait.
	if err := g.ctx.Err(); err != nil {
		return 0, err
	}
	done := make(chan result, 1)
	g.detached.Go(func() {
		deleted, err := g.sweep(g.ctx, grace, allowLargeSweep, true)
		callerGone := ctx.Err() != nil
		done <- result{deleted, err}
		if callerGone {
			// Nobody receives this outcome, so the log and GetLastGarbageCollection are its only record.
			level := slog.LevelInfo
			if err != nil {
				level = slog.LevelWarn
			}
			slog.Log(ctx, level, "on-demand gc sweep ended after its caller stopped waiting", "deleted", deleted, "err", err)
		}
	})
	select {
	case r := <-done:
		return r.deleted, r.err
	case <-ctx.Done():
		return 0, ctx.Err()
	}
}

// Preview counts what a guarded sweep would delete, under the same lock and refusals as a
// sweep. It stops when either its caller or the process does.
func (g *gcCoordinator) Preview(ctx context.Context, grace time.Duration) (chunkstore.SweepPlan, error) {
	if err := g.ctx.Err(); err != nil {
		return chunkstore.SweepPlan{}, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(g.ctx, cancel)()
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.checkQuarantine(); err != nil {
		return chunkstore.SweepPlan{}, err
	}
	return chunkstore.PreviewSweep(ctx, g.chunks, g.isReferenced(ctx), grace)
}

func (g *gcCoordinator) LastSweep() (gateway.SweepOutcome, bool) {
	g.lastMu.Lock()
	defer g.lastMu.Unlock()
	return g.last, g.hasLast
}

// wait blocks until every on-demand sweep has stopped.
func (g *gcCoordinator) wait() { g.detached.Wait() }

// sweep runs one GC pass and records its outcome, unless ctx ended, which means the process
// is stopping and the outcome would only hide the last real one. It is refused while any
// damaged manifest sits in quarantine, and allowLargeSweep does not lift that, so an admin
// must repair or delete the file first.
func (g *gcCoordinator) sweep(ctx context.Context, grace time.Duration, allowLargeSweep, onDemand bool) (int, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	var plan chunkstore.SweepPlan
	deleted, err := 0, g.checkQuarantine()
	if err == nil {
		guard := chunkstore.SweepGuard(allowLargeSweep)
		deleted, err = g.chunks.GarbageCollect(ctx, g.isReferenced(ctx), grace, func(p chunkstore.SweepPlan) error {
			plan = p
			return guard(p)
		})
		g.disk.Refresh()
	}
	if ctx.Err() != nil {
		return deleted, err
	}

	g.lastMu.Lock()
	defer g.lastMu.Unlock()
	g.last = gateway.SweepOutcome{
		FinishedAt:      time.Now(),
		OnDemand:        onDemand,
		AllowLargeSweep: allowLargeSweep,
		Plan:            plan,
		Deleted:         deleted,
		Err:             err,
	}
	g.hasLast = true
	return deleted, err
}

func (g *gcCoordinator) checkQuarantine() error {
	damaged, err := g.meta.QuarantinedManifests()
	if err != nil {
		return err
	}
	if len(damaged) > 0 {
		// File names only: this text reaches RunGarbageCollection callers.
		return fmt.Errorf("%w: %w: %s; repair each and move it back to the objects folder, or delete it, then GC resumes",
			chunkstore.ErrSweepRefused, gateway.ErrDamagedManifests, strings.Join(damaged, ", "))
	}
	return nil
}

func (g *gcCoordinator) isReferenced(ctx context.Context) func(string) (bool, error) {
	return func(hash string) (bool, error) { return g.meta.IsChunkReferenced(ctx, hash) }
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
			deleted, err := gc.sweep(ctx, grace, false, false)
			if errors.Is(err, gateway.ErrDamagedManifests) {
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
