package metadata

import (
	"context"
	"maps"
	"slices"
	"testing"

	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
)

func TestExpectedChunksAndObjectsUsingChunk(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store, err := NewLocalMetadataStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	commit := func(label, thumb string, size uint64, chunks ...string) string {
		t.Helper()
		obj, _, err := store.CommitObject(ctx, &lumavaultv1.CommitObjectRequest{
			Namespace:          lumavaultv1.Namespace_NAMESPACE_PHOTOS,
			SizeBytes:          size,
			ChunkSizeBytes:     10,
			Sha256Digest:       testHash(label),
			ChunkHashes:        chunks,
			ThumbnailChunkHash: thumb,
		})
		if err != nil {
			t.Fatal(err)
		}
		return obj.Id
	}

	shared, tail := testHash("shared"), testHash("tail")
	other, thumb := testHash("other"), testHash("thumb")
	first := commit("first", thumb, 14, shared, tail)
	// The second object's thumbnail is the first object's tail chunk, whose size stays known.
	second := commit("second", tail, 17, shared, other)

	wantSizes := map[string]int64{shared: 10, tail: 4, other: 7, thumb: 0}
	if got := store.ExpectedChunks(); !maps.Equal(got, wantSizes) {
		t.Errorf("ExpectedChunks = %v, want %v", got, wantSizes)
	}

	both := []string{first, second}
	slices.Sort(both)
	for hash, want := range map[string][]string{
		shared:              both,
		tail:                both,
		thumb:               {first},
		testHash("unknown"): nil,
		"":                  nil,
	} {
		if got := store.ObjectsUsingChunk(hash); !slices.Equal(got, want) {
			t.Errorf("ObjectsUsingChunk(%q) = %v, want %v", hash, got, want)
		}
	}

	if err := store.DeleteObject(ctx, first); err != nil {
		t.Fatal(err)
	}
	wantSizes = map[string]int64{shared: 10, tail: 0, other: 7}
	if got := store.ExpectedChunks(); !maps.Equal(got, wantSizes) {
		t.Errorf("ExpectedChunks after delete = %v, want %v", got, wantSizes)
	}
	if got := store.ObjectsUsingChunk(shared); !slices.Equal(got, []string{second}) {
		t.Errorf("ObjectsUsingChunk(shared) after delete = %v, want %v", got, []string{second})
	}
	if got := store.ObjectsUsingChunk(thumb); got != nil {
		t.Errorf("ObjectsUsingChunk(thumb) after delete = %v, want none", got)
	}
}
