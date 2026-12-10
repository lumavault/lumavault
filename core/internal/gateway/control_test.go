package gateway

import (
	"context"
	"os"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/core/internal/constants"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/durationpb"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

func (h *harness) wantNoObjects() {
	h.t.Helper()
	list, err := h.client.ListObjects(context.Background(), &lumavaultv1.ListObjectsRequest{Namespace: lumavaultv1.Namespace_NAMESPACE_CINEMA})
	if err != nil || len(list.GetObjects()) != 0 {
		h.t.Fatalf("expected no committed objects, got %v (err %v)", list.GetObjects(), err)
	}
}

func TestCommitInvalidMathSkipsChunkStore(t *testing.T) {
	h := newHarness(t)
	data := pattern(2500)
	_, hashes := split(data, 1000)

	cases := map[string]*lumavaultv1.CommitObjectRequest{
		"size with no chunks":   commitReq(data, 1000, nil),
		"too few chunks":        commitReq(data, 1000, hashes[:2]),
		"unspecified namespace": func() *lumavaultv1.CommitObjectRequest { r := commitReq(data, 1000, hashes); r.Namespace = 0; return r }(),
		"bad chunk hash":        commitReq(data, 1000, []string{hashes[0], "nothex", hashes[2]}),
		"chunk size too big":    commitReq(data, 64<<20+1, hashes[:1]),
	}
	for name, req := range cases {
		t.Run(name, func(t *testing.T) {
			h.chunks.reset()
			_, err := h.client.CommitObject(context.Background(), req)
			wantCode(t, err, connect.CodeInvalidArgument)
			if n := h.chunks.stats.Load(); n != 0 {
				t.Fatalf("StatChunks called %d times, want 0", n)
			}
		})
	}
	h.wantNoObjects()
}

func TestCommitMissingChunk(t *testing.T) {
	h := newHarness(t)
	data := pattern(2500)
	parts, hashes := split(data, 1000)
	h.putChunk(parts[0])
	h.putChunk(parts[2])

	_, err := h.client.CommitObject(context.Background(), commitReq(data, 1000, hashes))
	wantCode(t, err, connect.CodeFailedPrecondition)
	h.wantNoObjects()
}

func TestCommitMissingThumbnail(t *testing.T) {
	h := newHarness(t)
	data := pattern(2500)
	parts, hashes := split(data, 1000)
	for _, p := range parts {
		h.putChunk(p)
	}
	req := commitReq(data, 1000, hashes)
	req.ThumbnailChunkHash = sha([]byte("never uploaded"))

	_, err := h.client.CommitObject(context.Background(), req)
	wantCode(t, err, connect.CodeFailedPrecondition)
	h.wantNoObjects()
}

func TestCommitChunkSizeMismatch(t *testing.T) {
	h := newHarness(t)
	a, b, c := pattern(1000), pattern(999), pattern(500)
	for _, p := range [][]byte{a, b, c} {
		h.putChunk(p)
	}

	t.Run("interior chunk short", func(t *testing.T) {
		req := commitReq(make([]byte, 2500), 1000, []string{sha(a), sha(b), sha(c)})
		_, err := h.client.CommitObject(context.Background(), req)
		wantCode(t, err, connect.CodeFailedPrecondition)
	})
	t.Run("tail chunk wrong size", func(t *testing.T) {
		req := commitReq(make([]byte, 2400), 1000, []string{sha(a), sha(a), sha(c)})
		_, err := h.client.CommitObject(context.Background(), req)
		wantCode(t, err, connect.CodeFailedPrecondition)
	})
	h.wantNoObjects()
}

func TestCommitEmptyObjectRejected(t *testing.T) {
	h := newHarness(t)
	_, err := h.client.CommitObject(context.Background(), commitReq(nil, 0, nil))
	wantCode(t, err, connect.CodeInvalidArgument)
	if n := h.chunks.stats.Load(); n != 0 {
		t.Fatalf("StatChunks called %d times for empty object, want 0", n)
	}
	h.wantNoObjects()
}

// A stored 0-byte manifest fails the commit rules on load, so it is quarantined and reads as not found.
func TestLegacyEmptyObjectQuarantined(t *testing.T) {
	legacy := legacyEmptyObject()
	h := newHarness(t, legacy)
	_, err := h.client.GetObject(context.Background(), &lumavaultv1.GetObjectRequest{ObjectId: legacy.GetId()})
	wantCode(t, err, connect.CodeNotFound)
}

func TestUpdateMissingThumbnail(t *testing.T) {
	h := newHarness(t)
	obj := h.upload(pattern(10), 10)
	_, err := h.client.UpdateObjectMetadata(context.Background(), &lumavaultv1.UpdateObjectMetadataRequest{
		Object:     &lumavaultv1.ObjectMetadata{Id: obj.GetId(), ThumbnailChunkHash: sha([]byte("missing"))},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"thumbnail_chunk_hash"}},
	})
	wantCode(t, err, connect.CodeFailedPrecondition)

	// A thumbnail value outside the mask is ignored, so no chunk check happens.
	h.chunks.reset()
	_, err = h.client.UpdateObjectMetadata(context.Background(), &lumavaultv1.UpdateObjectMetadataRequest{
		Object:     &lumavaultv1.ObjectMetadata{Id: obj.GetId(), Filename: "x", ThumbnailChunkHash: sha([]byte("missing"))},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"filename"}},
	})
	if err != nil || h.chunks.stats.Load() != 0 {
		t.Fatalf("filename-only update: err %v, stats %d", err, h.chunks.stats.Load())
	}
}

func TestControlErrorMapping(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()

	_, err := h.client.GetObject(ctx, &lumavaultv1.GetObjectRequest{ObjectId: "../etc"})
	wantCode(t, err, connect.CodeInvalidArgument)
	_, err = h.client.GetObject(ctx, &lumavaultv1.GetObjectRequest{ObjectId: "nope"})
	wantCode(t, err, connect.CodeNotFound)
	_, err = h.client.DeleteObject(ctx, &lumavaultv1.DeleteObjectRequest{ObjectId: "nope"})
	wantCode(t, err, connect.CodeNotFound)
	_, err = h.client.HasChunks(ctx, &lumavaultv1.HasChunksRequest{ChunkHashes: []string{"ZZ"}})
	wantCode(t, err, connect.CodeInvalidArgument)
	_, err = h.client.ListObjects(ctx, &lumavaultv1.ListObjectsRequest{})
	wantCode(t, err, connect.CodeInvalidArgument)
}

func TestRunGarbageCollectionNotConfigured(t *testing.T) {
	h := newHarness(t)
	_, err := h.client.RunGarbageCollection(context.Background(), &lumavaultv1.RunGarbageCollectionRequest{})
	wantCode(t, err, connect.CodeFailedPrecondition)
}

func TestRunGarbageCollectionGracePeriodAndOverride(t *testing.T) {
	h := newHarnessWith(t, []Option{WithOnDemandGC(24*time.Hour, nil)})
	ctx := context.Background()

	orphan := pattern(128)
	kept := pattern(64)
	orphanHash := sha(orphan)
	keptHash := sha(kept)
	h.putChunk(orphan)
	h.upload(kept, 64)
	// Both chunks are older than the floor but younger than the default grace.
	h.backdate(orphanHash, 2*time.Hour)
	h.backdate(keptHash, 2*time.Hour)

	// A grace below the floor is rejected before touching disk.
	for _, grace := range []time.Duration{-time.Second, 0, constants.MinGCGracePeriod - time.Second} {
		_, err := h.client.RunGarbageCollection(ctx, &lumavaultv1.RunGarbageCollectionRequest{
			GracePeriod: durationpb.New(grace),
		})
		wantCode(t, err, connect.CodeInvalidArgument)
	}

	// Default 24h grace period keeps the orphan chunk.
	res, err := h.client.RunGarbageCollection(ctx, &lumavaultv1.RunGarbageCollectionRequest{})
	if err != nil {
		t.Fatalf("RunGarbageCollection default grace: %v", err)
	}
	if res.GetDeletedCount() != 0 {
		t.Fatalf("deleted_count = %d, want 0 within grace period", res.GetDeletedCount())
	}
	if _, err := os.Stat(h.chunkPath(orphanHash)); err != nil {
		t.Fatalf("orphan chunk removed inside grace period: %v", err)
	}

	// The minimum grace removes the older unreferenced chunk while keeping referenced chunks.
	res, err = h.client.RunGarbageCollection(ctx, &lumavaultv1.RunGarbageCollectionRequest{
		GracePeriod: durationpb.New(constants.MinGCGracePeriod),
	})
	if err != nil {
		t.Fatalf("RunGarbageCollection minimum grace: %v", err)
	}
	if res.GetDeletedCount() != 1 {
		t.Fatalf("deleted_count = %d, want 1", res.GetDeletedCount())
	}
	if _, err := os.Stat(h.chunkPath(orphanHash)); !os.IsNotExist(err) {
		t.Fatalf("expected orphan chunk to be removed, stat err = %v", err)
	}
	if _, err := os.Stat(h.chunkPath(keptHash)); err != nil {
		t.Fatalf("referenced chunk removed by GC: %v", err)
	}
}

// With no object referencing any chunk, GC refuses unless allow_large_sweep is set.
func TestRunGarbageCollectionRefusesWithNoObjects(t *testing.T) {
	h := newHarnessWith(t, []Option{WithOnDemandGC(24*time.Hour, nil)})
	ctx := context.Background()
	orphan := pattern(128)
	h.putChunk(orphan)
	h.backdate(sha(orphan), 2*time.Hour)
	req := &lumavaultv1.RunGarbageCollectionRequest{GracePeriod: durationpb.New(constants.MinGCGracePeriod)}

	_, err := h.client.RunGarbageCollection(ctx, req)
	wantCode(t, err, connect.CodeFailedPrecondition)
	if _, err := os.Stat(h.chunkPath(sha(orphan))); err != nil {
		t.Fatalf("refused sweep removed the chunk: %v", err)
	}

	req.AllowLargeSweep = true
	res, err := h.client.RunGarbageCollection(ctx, req)
	if err != nil {
		t.Fatalf("RunGarbageCollection with allow_large_sweep: %v", err)
	}
	if res.GetDeletedCount() != 1 {
		t.Fatalf("deleted_count = %d, want 1", res.GetDeletedCount())
	}
}

// After most objects are deleted, the preview counts what a sweep would delete and reports
// the too-large refusal, without deleting anything.
func TestPreviewGarbageCollectionAfterLargeDelete(t *testing.T) {
	h := newHarnessWith(t, []Option{WithOnDemandGC(24*time.Hour, nil)})
	ctx := context.Background()
	big := pattern(1500)
	_, bigHashes := split(big, 10)
	bigObj := h.upload(big, 10)
	kept := []byte("kept-object-data")
	_, keptHashes := split(kept, 8)
	h.upload(kept, 8)
	if _, err := h.client.DeleteObject(ctx, &lumavaultv1.DeleteObjectRequest{ObjectId: bigObj.GetId()}); err != nil {
		t.Fatal(err)
	}
	for _, hash := range append(slices.Clone(bigHashes), keptHashes...) {
		h.backdate(hash, 2*constants.MinGCGracePeriod)
	}

	_, err := h.client.PreviewGarbageCollection(ctx, &lumavaultv1.PreviewGarbageCollectionRequest{GracePeriod: durationpb.New(time.Minute)})
	wantCode(t, err, connect.CodeInvalidArgument)

	res, err := h.client.PreviewGarbageCollection(ctx, &lumavaultv1.PreviewGarbageCollectionRequest{
		GracePeriod: durationpb.New(constants.MinGCGracePeriod),
	})
	if err != nil {
		t.Fatalf("PreviewGarbageCollection: %v", err)
	}
	want := &lumavaultv1.PreviewGarbageCollectionResponse{
		TotalChunks:      152,
		ReferencedChunks: 2,
		DeleteChunks:     150,
		DeleteBytes:      1500,
		Refusal:          lumavaultv1.GarbageCollectionRefusal_GARBAGE_COLLECTION_REFUSAL_TOO_LARGE,
	}
	if !proto.Equal(res, want) {
		t.Fatalf("preview = %v, want %v", res, want)
	}
	for _, hash := range bigHashes {
		if _, err := os.Stat(h.chunkPath(hash)); err != nil {
			t.Fatalf("preview removed chunk %s: %v", hash, err)
		}
	}

	// The default 24h grace keeps every chunk, so nothing would be deleted or refused.
	res, err = h.client.PreviewGarbageCollection(ctx, &lumavaultv1.PreviewGarbageCollectionRequest{})
	if err != nil || res.GetDeleteChunks() != 0 || res.GetRefusal() != lumavaultv1.GarbageCollectionRefusal_GARBAGE_COLLECTION_REFUSAL_UNSPECIFIED {
		t.Fatalf("preview with default grace = %v, %v; want nothing to delete", res, err)
	}

	// Without a GarbageCollector of its own the Gateway keeps no last sweep.
	last, err := h.client.GetLastGarbageCollection(ctx, &lumavaultv1.GetLastGarbageCollectionRequest{})
	if err != nil || last.GetLastSweep() != nil {
		t.Fatalf("GetLastGarbageCollection = %v, %v; want no last sweep", last, err)
	}
}

// A GC sweep that lands between a commit's chunk check and its metadata write must not
// remove the chunks, even when their last lease is older than the shortest allowed grace.
func TestCommitKeepsChunksFromConcurrentGC(t *testing.T) {
	h := newHarnessWith(t, []Option{WithOnDemandGC(24*time.Hour, nil)})
	ctx := context.Background()
	data := pattern(2500)
	parts, hashes := split(data, 1000)
	for _, p := range parts {
		h.putChunk(p)
	}
	thumb := []byte("thumbnail")
	h.putChunk(thumb)
	for _, hash := range append(slices.Clone(hashes), sha(thumb)) {
		h.backdate(hash, 2*constants.MinGCGracePeriod)
	}

	var swept atomic.Int64
	h.chunks.afterStat = func() {
		res, err := h.client.RunGarbageCollection(ctx, &lumavaultv1.RunGarbageCollectionRequest{
			GracePeriod: durationpb.New(constants.MinGCGracePeriod),
		})
		if err != nil {
			t.Errorf("RunGarbageCollection mid-commit: %v", err)
			return
		}
		swept.Add(int64(res.GetDeletedCount()))
	}

	req := commitReq(data, 1000, hashes)
	req.ThumbnailChunkHash = sha(thumb)
	res, err := h.client.CommitObject(ctx, req)
	if err != nil {
		t.Fatalf("CommitObject: %v", err)
	}
	h.chunks.afterStat = nil
	if n := swept.Load(); n != 0 {
		t.Fatalf("mid-commit GC deleted %d files, want 0", n)
	}
	for _, hash := range res.GetObject().GetChunkHashes() {
		if _, err := os.Stat(h.chunkPath(hash)); err != nil {
			t.Fatalf("committed chunk %s missing: %v", hash, err)
		}
	}
	if _, err := os.Stat(h.chunkPath(sha(thumb))); err != nil {
		t.Fatalf("committed thumbnail missing: %v", err)
	}
}
