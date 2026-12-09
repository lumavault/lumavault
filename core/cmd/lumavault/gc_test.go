package main

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lumavault/lumavault/core/internal/chunkstore"
	"github.com/lumavault/lumavault/core/internal/gateway"
	"github.com/lumavault/lumavault/core/internal/metadata"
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
