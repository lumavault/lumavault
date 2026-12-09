package main

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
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
	gc := newGCCoordinator(cs, ms, gateway.NewDiskMeter(dataDir))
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

	gc := newGCCoordinator(cs, ms, gateway.NewDiskMeter(dataDir))
	if _, err := gc.sweep(ctx, 24*time.Hour, true); !errors.Is(err, chunkstore.ErrSweepRefused) || !errors.Is(err, errDamagedManifests) {
		t.Fatalf("on-demand sweep with allow_large_sweep: got %v, want a damaged-manifest refusal", err)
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
	deleted, err := gc.sweep(context.Background(), 24*time.Hour, false)
	if err != nil || deleted != 3 {
		t.Fatalf("sweep after the admin removed the damaged file: deleted %d, err %v; want 3", deleted, err)
	}
	if _, err := os.Stat(chunkFile(dataDir, sha(kept))); err != nil {
		t.Fatalf("GC removed a referenced chunk: %v", err)
	}
}
