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

// GCFunc runs one chunk garbage-collection sweep with the given grace period and returns the
// number of deleted files. allowLargeSweep lifts chunkstore.SweepGuard's refusals.
type GCFunc func(ctx context.Context, grace time.Duration, allowLargeSweep bool) (int, error)

// gateway implements lumavaultv1connect.StorageServiceHandler and the data plane handlers.
type gateway struct {
	meta   metadata.MetadataStore
	chunks chunkstore.ChunkStore
	// auth is nil when storage ticket checks are off.
	auth *gatewayAuth
	// onDemandGC is nil when the server was built without WithOnDemandGC.
	onDemandGC     GCFunc
	defaultGCGrace time.Duration
	gcMu           sync.Mutex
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

// WithOnDemandGC enables the RunGarbageCollection RPC. When run is nil, the handler
// runs ChunkStore.GarbageCollect directly behind an internal mutex.
func WithOnDemandGC(defaultGrace time.Duration, run GCFunc) Option {
	return func(g *gateway) {
		g.defaultGCGrace = defaultGrace
		if run != nil {
			g.onDemandGC = run
			return
		}
		g.onDemandGC = func(ctx context.Context, grace time.Duration, allowLargeSweep bool) (int, error) {
			g.gcMu.Lock()
			defer g.gcMu.Unlock()
			return g.chunks.GarbageCollect(ctx, func(hash string) (bool, error) {
				return g.meta.IsChunkReferenced(ctx, hash)
			}, grace, chunkstore.SweepGuard(allowLargeSweep))
		}
	}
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
