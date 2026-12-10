// Package gateway serves the client-facing LumaVault API: the Connect-RPC StorageService
// control plane and the raw HTTP data plane for chunk transfers and byte-range streaming.
// It talks only to the MetadataStore and ChunkStore interfaces.
package gateway

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"sync"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"github.com/lumavault/lumavault/core/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/core/internal/chunkstore"
	"github.com/lumavault/lumavault/core/internal/metadata"
)

// ErrDamagedManifests marks a sweep refused because damaged object manifests sit in quarantine.
// GarbageCollector implementations wrap it together with chunkstore.ErrSweepRefused.
var ErrDamagedManifests = errors.New("damaged manifests are in quarantine")

// GarbageCollector runs chunk garbage-collection sweeps and remembers how the last one ended.
// A refused sweep or preview returns an error wrapping chunkstore.ErrSweepRefused and one of
// chunkstore.ErrNoReferencedChunks, chunkstore.ErrSweepTooLarge or ErrDamagedManifests.
type GarbageCollector interface {
	// Sweep runs one on-demand sweep and returns the number of deleted files.
	// allowLargeSweep lifts chunkstore.SweepGuard's refusals.
	Sweep(ctx context.Context, grace time.Duration, allowLargeSweep bool) (int, error)
	// Preview counts what a sweep without allowLargeSweep would delete and deletes nothing.
	// A refusal comes back as the error, together with the plan.
	Preview(ctx context.Context, grace time.Duration) (chunkstore.SweepPlan, error)
	// LastSweep returns the last sweep's outcome, or false when none has ended yet.
	LastSweep() (SweepOutcome, bool)
}

// SweepOutcome is how one garbage-collection sweep ended.
type SweepOutcome struct {
	FinishedAt      time.Time
	OnDemand        bool
	AllowLargeSweep bool
	Plan            chunkstore.SweepPlan
	Deleted         int
	// Err is nil when the sweep finished. It wraps chunkstore.ErrSweepRefused when refused.
	Err error
}

// gateway implements lumavaultv1connect.StorageServiceHandler and the data plane handlers.
type gateway struct {
	meta   metadata.MetadataStore
	chunks chunkstore.ChunkStore
	// auth is nil when storage ticket checks are off.
	auth *gatewayAuth
	// gc is nil when the server was built without WithOnDemandGC.
	gc             GarbageCollector
	defaultGCGrace time.Duration
	// disk is nil when the server was built without WithDiskUsage.
	disk         *DiskMeter
	reserveBytes uint64
	// readyDir is empty when the server was built without WithReadinessProbe.
	readyDir string
}

// WithReadinessProbe enables GET /readyz, which answers ok only while dir accepts a write.
func WithReadinessProbe(dir string) Option {
	return func(g *gateway) {
		g.readyDir = dir
	}
}

// WithOnDemandGC enables the RunGarbageCollection, PreviewGarbageCollection and
// GetLastGarbageCollection RPCs. When gc is nil, sweeps run ChunkStore.GarbageCollect
// directly behind an internal mutex and no last sweep is kept.
func WithOnDemandGC(defaultGrace time.Duration, gc GarbageCollector) Option {
	return func(g *gateway) {
		g.defaultGCGrace = defaultGrace
		g.gc = gc
		if gc == nil {
			g.gc = &directGC{meta: g.meta, chunks: g.chunks}
		}
	}
}

// directGC is the GarbageCollector for servers built without one, such as tests.
type directGC struct {
	mu     sync.Mutex
	meta   metadata.MetadataStore
	chunks chunkstore.ChunkStore
}

func (d *directGC) Sweep(ctx context.Context, grace time.Duration, allowLargeSweep bool) (int, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.chunks.GarbageCollect(ctx, d.isReferenced(ctx), grace, chunkstore.SweepGuard(allowLargeSweep))
}

func (d *directGC) Preview(ctx context.Context, grace time.Duration) (chunkstore.SweepPlan, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	plan, err := d.chunks.PlanSweep(ctx, d.isReferenced(ctx), grace)
	if err != nil {
		return plan, err
	}
	return plan, chunkstore.SweepGuard(false)(plan)
}

func (d *directGC) LastSweep() (SweepOutcome, bool) { return SweepOutcome{}, false }

func (d *directGC) isReferenced(ctx context.Context) func(string) (bool, error) {
	return func(hash string) (bool, error) { return d.meta.IsChunkReferenced(ctx, hash) }
}

var _ lumavaultv1connect.StorageServiceHandler = (*gateway)(nil)

// NewHandler returns the full Gateway HTTP handler: Connect, gRPC, and gRPC-Web routes for
// StorageService, the chunk and stream data plane routes, GET /healthz, GET /readyz when
// WithReadinessProbe is set, CORS, and a request id on every log line.
func NewHandler(meta metadata.MetadataStore, chunks chunkstore.ChunkStore, opts ...Option) http.Handler {
	gw := &gateway{meta: meta, chunks: chunks}
	for _, opt := range opts {
		opt(gw)
	}

	server := connect.NewServer()
	lumavaultv1connect.RegisterStorageServiceHandler(server, gw)

	mux := http.NewServeMux()
	connecthttp.Mount(mux, server, connecthttp.WithReadMaxBytes(controlPlaneReadMaxBytes))

	// GET patterns also match HEAD requests.
	mux.HandleFunc(routePutChunk, gw.putChunk)
	mux.HandleFunc(routeGetChunk, gw.getChunk)
	mux.HandleFunc(routeStream, gw.stream)
	mux.HandleFunc(routeHealthz, healthz)
	if gw.readyDir != "" {
		mux.HandleFunc(routeReadyz, gw.readyz)
	}

	return withRequestLog(withCORS(mux))
}

func healthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": healthStatusOK})
}

// readyz answers ok when a small file can be written, synced, and removed in the data folder,
// so a container healthcheck catches an unmounted, read-only, or full disk. The reason for a
// failure goes only to the log.
func (g *gateway) readyz(w http.ResponseWriter, r *http.Request) {
	done := make(chan error, 1)
	// File calls cannot be cancelled, so a hung disk leaves this goroutine behind instead of
	// the request.
	go func() { done <- probeDir(g.readyDir) }()
	var err error
	select {
	case err = <-done:
	case <-time.After(readyProbeTimeout):
		err = errors.New("data folder write timed out")
	case <-r.Context().Done():
		err = r.Context().Err()
	}
	if err != nil {
		slog.WarnContext(r.Context(), "gateway: not ready", "dir", g.readyDir, "err", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": healthStatusUnavailable})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": healthStatusOK})
}

// probeDir writes, syncs, and removes a uniquely named file in dir, so concurrent probes never
// touch the same file.
func probeDir(dir string) error {
	f, err := os.CreateTemp(dir, readyProbePattern)
	if err != nil {
		return err
	}
	_, werr := f.Write([]byte(healthStatusOK))
	if werr == nil {
		werr = f.Sync()
	}
	return errors.Join(werr, f.Close(), os.Remove(f.Name()))
}
