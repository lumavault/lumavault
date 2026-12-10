package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/core/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/core/internal/chunkstore"
	"github.com/lumavault/lumavault/core/internal/gateway"
	"github.com/lumavault/lumavault/core/internal/metadata"
	"google.golang.org/protobuf/proto"
)

// lockedBuffer lets the GC goroutine log while the test reads.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// An empty metadata folder beside a full chunk store, as after a wrong mount or a partial
// restore, makes the scheduled sweep log a warning and delete nothing.
func TestScheduledGCRefusesWithEmptyMetadata(t *testing.T) {
	dataDir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cs, err := chunkstore.NewLocalChunkStore(filepath.Join(dataDir, chunkStoreSubdir))
	if err != nil {
		t.Fatal(err)
	}
	ms, err := metadata.NewLocalMetadataStore(filepath.Join(dataDir, metadataSubdir))
	if err != nil {
		t.Fatal(err)
	}
	var hashes []string
	old := time.Now().Add(-48 * time.Hour)
	for _, b := range [][]byte{[]byte("chunk one"), []byte("chunk two")} {
		if _, err := cs.PutChunk(ctx, sha(b), bytes.NewReader(b)); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(chunkFile(dataDir, sha(b)), old, old); err != nil {
			t.Fatal(err)
		}
		hashes = append(hashes, sha(b))
	}

	logs := &lockedBuffer{}
	gc := newGCCoordinator(ctx, cs, ms, gateway.NewDiskMeter(dataDir))
	done := make(chan struct{})
	go func() {
		runGC(ctx, slog.New(slog.NewTextHandler(logs, nil)), gc, 10*time.Millisecond, 24*time.Hour)
		close(done)
	}()

	deadline := time.Now().Add(5 * time.Second)
	for !strings.Contains(logs.String(), "gc sweep refused") {
		if time.Now().After(deadline) {
			t.Fatalf("no refusal logged; logs:\n%s", logs.String())
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	<-done
	for _, h := range hashes {
		if _, err := os.Stat(chunkFile(dataDir, h)); err != nil {
			t.Fatalf("scheduled GC removed chunk %s: %v", h, err)
		}
	}

	last := lastSweep(t, serveGC(t, cs, ms, gc))
	if last.GetOnDemand() || last.GetRefusal() != lumavaultv1.GarbageCollectionRefusal_GARBAGE_COLLECTION_REFUSAL_NO_REFERENCES ||
		last.GetTotalChunks() != 2 || last.GetDeleteChunks() != 2 || last.GetDeletedCount() != 0 || last.GetError() != "" {
		t.Fatalf("last sweep = %v, want a scheduled no-references refusal of 2 chunks", last)
	}
}

// serveGC serves the Gateway with gc and returns a client for it.
func serveGC(t *testing.T, cs chunkstore.ChunkStore, ms *metadata.LocalMetadataStore, gc *gcCoordinator) lumavaultv1connect.StorageServiceClient {
	t.Helper()
	srv := httptest.NewServer(gateway.NewHandler(ms, cs, gateway.WithOnDemandGC(24*time.Hour, gc)))
	t.Cleanup(srv.Close)
	return lumavaultv1connect.NewStorageServiceClient(connect.NewClient(connecthttp.NewTransport(srv.Client(), srv.URL)))
}

func lastSweep(t *testing.T, client lumavaultv1connect.StorageServiceClient) *lumavaultv1.GarbageCollectionSweep {
	t.Helper()
	res, err := client.GetLastGarbageCollection(context.Background(), &lumavaultv1.GetLastGarbageCollectionRequest{})
	if err != nil {
		t.Fatalf("GetLastGarbageCollection: %v", err)
	}
	return res.GetLastSweep()
}

// writeTruncatedManifest stores a manifest for a two-chunk object whose file was cut off after
// its first chunk hash, as a crash or partial restore might leave it.
func writeTruncatedManifest(t *testing.T, dataDir, firstChunk string) {
	t.Helper()
	id := "11111111-1111-4111-8111-111111111111"
	raw, err := proto.Marshal(&lumavaultv1.ObjectMetadata{
		Id:             id,
		Namespace:      lumavaultv1.Namespace_NAMESPACE_CINEMA,
		SizeBytes:      20,
		ChunkSizeBytes: 10,
		Sha256Digest:   sha([]byte("whole object")),
		ChunkHashes:    []string{firstChunk},
	})
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(dataDir, metadataSubdir, "objects")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, id+".pb"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

// While a damaged manifest sits in quarantine no sweep deletes anything, even one that lifts
// the size guard, because the damaged file may have listed any chunk. Removing the file lets
// GC resume without a restart.
func TestGCPausedWhileManifestsQuarantined(t *testing.T) {
	dataDir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cs, err := chunkstore.NewLocalChunkStore(filepath.Join(dataDir, chunkStoreSubdir))
	if err != nil {
		t.Fatal(err)
	}
	kept, listed, unlisted, orphan := []byte("kept"), []byte("listed"), []byte("unlisted"), []byte("orphan")
	old := time.Now().Add(-48 * time.Hour)
	for _, b := range [][]byte{kept, listed, unlisted, orphan} {
		if _, err := cs.PutChunk(ctx, sha(b), bytes.NewReader(b)); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(chunkFile(dataDir, sha(b)), old, old); err != nil {
			t.Fatal(err)
		}
	}
	writeTruncatedManifest(t, dataDir, sha(listed))
	ms, err := metadata.NewLocalMetadataStore(filepath.Join(dataDir, metadataSubdir))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := ms.CommitObject(ctx, &lumavaultv1.CommitObjectRequest{
		Namespace:      lumavaultv1.Namespace_NAMESPACE_GAMES,
		SizeBytes:      uint64(len(kept)),
		ChunkSizeBytes: uint32(len(kept)),
		Sha256Digest:   sha(kept),
		ChunkHashes:    []string{sha(kept)},
	}); err != nil {
		t.Fatal(err)
	}
	if len(ms.DamagedAtLoad()) != 1 {
		t.Fatalf("truncated manifest not quarantined: %v", ms.DamagedAtLoad())
	}

	// The coordinator outlives ctx, which stops only the scheduled loop below.
	gc := newGCCoordinator(context.Background(), cs, ms, gateway.NewDiskMeter(dataDir))
	client := serveGC(t, cs, ms, gc)
	preview, err := client.PreviewGarbageCollection(ctx, &lumavaultv1.PreviewGarbageCollectionRequest{})
	if err != nil || preview.GetRefusal() != lumavaultv1.GarbageCollectionRefusal_GARBAGE_COLLECTION_REFUSAL_DAMAGED_MANIFESTS {
		t.Fatalf("preview = %v, %v; want a damaged-manifests refusal", preview, err)
	}
	if _, err := gc.Sweep(ctx, 24*time.Hour, true); !errors.Is(err, chunkstore.ErrSweepRefused) || !errors.Is(err, gateway.ErrDamagedManifests) {
		t.Fatalf("on-demand sweep with allow_large_sweep: got %v, want a damaged-manifest refusal", err)
	}
	if last := lastSweep(t, client); !last.GetOnDemand() || last.GetRefusal() != lumavaultv1.GarbageCollectionRefusal_GARBAGE_COLLECTION_REFUSAL_DAMAGED_MANIFESTS {
		t.Fatalf("last sweep = %v, want an on-demand damaged-manifests refusal", last)
	}

	logs := &lockedBuffer{}
	done := make(chan struct{})
	go func() {
		runGC(ctx, slog.New(slog.NewTextHandler(logs, nil)), gc, 10*time.Millisecond, 24*time.Hour)
		close(done)
	}()
	deadline := time.Now().Add(5 * time.Second)
	for !strings.Contains(logs.String(), "damaged manifests are in quarantine") {
		if time.Now().After(deadline) {
			t.Fatalf("no damaged-manifest refusal logged; logs:\n%s", logs.String())
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	<-done
	for _, b := range [][]byte{kept, listed, unlisted, orphan} {
		if _, err := os.Stat(chunkFile(dataDir, sha(b))); err != nil {
			t.Fatalf("GC removed chunk %q while a manifest was quarantined: %v", b, err)
		}
	}

	if err := os.Remove(ms.DamagedAtLoad()[0].MovedTo); err != nil {
		t.Fatal(err)
	}
	deleted, err := gc.Sweep(context.Background(), 24*time.Hour, false)
	if err != nil || deleted != 3 {
		t.Fatalf("sweep after the admin removed the damaged file: deleted %d, err %v; want 3", deleted, err)
	}
	if _, err := os.Stat(chunkFile(dataDir, sha(kept))); err != nil {
		t.Fatalf("GC removed a referenced chunk: %v", err)
	}
}

// gatedChunks holds each GarbageCollect until release is closed, so a test can stop waiting
// for a sweep while it runs.
type gatedChunks struct {
	chunkstore.ChunkStore
	started, release chan struct{}
}

func (c *gatedChunks) GarbageCollect(ctx context.Context, isReferenced func(string) (bool, error), grace time.Duration, approve func(chunkstore.SweepPlan) error) (int, error) {
	close(c.started)
	<-c.release
	return c.ChunkStore.GarbageCollect(ctx, isReferenced, grace, approve)
}

// storeWithOrphan returns stores holding one unreferenced chunk past a 24h grace, and that chunk.
func storeWithOrphan(t *testing.T) (string, *chunkstore.LocalChunkStore, *metadata.LocalMetadataStore, []byte) {
	t.Helper()
	dataDir := t.TempDir()
	cs, err := chunkstore.NewLocalChunkStore(filepath.Join(dataDir, chunkStoreSubdir))
	if err != nil {
		t.Fatal(err)
	}
	ms, err := metadata.NewLocalMetadataStore(filepath.Join(dataDir, metadataSubdir))
	if err != nil {
		t.Fatal(err)
	}
	orphan := []byte("orphan")
	if _, err := cs.PutChunk(context.Background(), sha(orphan), bytes.NewReader(orphan)); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(chunkFile(dataDir, sha(orphan)), old, old); err != nil {
		t.Fatal(err)
	}
	return dataDir, cs, ms, orphan
}

// An on-demand sweep keeps going after its caller cancels, and its outcome shows as the last sweep.
func TestOnDemandSweepOutlivesCaller(t *testing.T) {
	dataDir, cs, ms, orphan := storeWithOrphan(t)
	gated := &gatedChunks{ChunkStore: cs, started: make(chan struct{}), release: make(chan struct{})}
	gc := newGCCoordinator(context.Background(), gated, ms, gateway.NewDiskMeter(dataDir))
	reqCtx, cancelReq := context.WithCancel(context.Background())
	errc := make(chan error, 1)
	go func() {
		_, err := gc.Sweep(reqCtx, 24*time.Hour, true)
		errc <- err
	}()
	<-gated.started
	cancelReq()
	if err := <-errc; !errors.Is(err, context.Canceled) {
		t.Fatalf("Sweep after its caller cancelled = %v, want context.Canceled", err)
	}
	close(gated.release)
	gc.wait()

	if _, err := os.Stat(chunkFile(dataDir, sha(orphan))); !os.IsNotExist(err) {
		t.Fatalf("detached sweep left the orphan chunk, stat err = %v", err)
	}
	last := lastSweep(t, serveGC(t, cs, ms, gc))
	if !last.GetOnDemand() || !last.GetAllowLargeSweep() || last.GetDeletedCount() != 1 || last.GetDeleteBytes() != uint64(len(orphan)) ||
		last.GetRefusal() != lumavaultv1.GarbageCollectionRefusal_GARBAGE_COLLECTION_REFUSAL_UNSPECIFIED || last.GetError() != "" || last.GetFinishedAt() == nil {
		t.Fatalf("last sweep = %v, want the detached sweep that deleted 1 chunk", last)
	}
}

// Shutdown stops a running on-demand sweep, and the stopped sweep does not replace the last
// sweep result. Later calls are refused.
func TestShutdownStopsOnDemandSweep(t *testing.T) {
	dataDir, cs, ms, orphan := storeWithOrphan(t)
	gated := &gatedChunks{ChunkStore: cs, started: make(chan struct{}), release: make(chan struct{})}
	procCtx, shutdown := context.WithCancel(context.Background())
	gc := newGCCoordinator(procCtx, gated, ms, gateway.NewDiskMeter(dataDir))
	errc := make(chan error, 1)
	go func() {
		_, err := gc.Sweep(context.Background(), 24*time.Hour, true)
		errc <- err
	}()
	<-gated.started
	shutdown()
	close(gated.release)
	if err := <-errc; !errors.Is(err, context.Canceled) {
		t.Fatalf("Sweep stopped by shutdown = %v, want context.Canceled", err)
	}
	gc.wait()

	if _, err := os.Stat(chunkFile(dataDir, sha(orphan))); err != nil {
		t.Fatalf("sweep stopped by shutdown still removed the chunk: %v", err)
	}
	if last, ok := gc.LastSweep(); ok {
		t.Fatalf("last sweep = %+v, want none recorded for a sweep stopped by shutdown", last)
	}
	if _, err := gc.Sweep(context.Background(), 24*time.Hour, true); !errors.Is(err, context.Canceled) {
		t.Fatalf("Sweep after shutdown = %v, want context.Canceled", err)
	}
	if _, err := gc.Preview(context.Background(), 24*time.Hour); !errors.Is(err, context.Canceled) {
		t.Fatalf("Preview after shutdown = %v, want context.Canceled", err)
	}
}

// failingChunks fails every GarbageCollect with an error that names a file path.
type failingChunks struct{ chunkstore.ChunkStore }

func (failingChunks) GarbageCollect(context.Context, func(string) (bool, error), time.Duration, func(chunkstore.SweepPlan) error) (int, error) {
	return 0, fmt.Errorf("chunkstore: read /data/chunks/ab: %w", os.ErrPermission)
}

// A sweep that fails for a reason other than a refusal shows in the last sweep's error, with
// internal details such as file paths kept off the wire.
func TestLastSweepHidesInternalError(t *testing.T) {
	dataDir, cs, ms, _ := storeWithOrphan(t)
	gc := newGCCoordinator(context.Background(), failingChunks{cs}, ms, gateway.NewDiskMeter(dataDir))
	if _, err := gc.Sweep(context.Background(), 24*time.Hour, false); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("Sweep = %v, want the disk error", err)
	}
	last := lastSweep(t, serveGC(t, cs, ms, gc))
	if last.GetError() != "internal error, see the Gateway log" || last.GetRefusal() != lumavaultv1.GarbageCollectionRefusal_GARBAGE_COLLECTION_REFUSAL_UNSPECIFIED {
		t.Fatalf("last sweep = %v, want a hidden internal error and no refusal", last)
	}
}
