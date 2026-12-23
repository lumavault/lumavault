package metadata

import "slices"

// ExpectedChunks returns every chunk the loaded manifests list, keyed by hash, with the size in
// bytes it should have on disk. A size of 0 means no manifest records one, which is the case for
// a chunk used only as a thumbnail.
func (s *LocalMetadataStore) ExpectedChunks() map[string]int64 {
	s.mu.RLock()
	defer s.mu.RUnlock()

	sizes := make(map[string]int64, len(s.engine.chunkRefs))
	for _, obj := range s.engine.objects {
		last := len(obj.ChunkHashes) - 1
		for i, hash := range obj.ChunkHashes {
			size := int64(obj.ChunkSizeBytes)
			if i == last {
				size = int64(obj.SizeBytes) - int64(last)*size
			}
			// Manifests disagree only if one is damaged, since the Gateway checks sizes at
			// commit. The larger size wins so every call gives the same answer.
			sizes[hash] = max(sizes[hash], size)
		}
		if thumb := obj.ThumbnailChunkHash; thumb != "" {
			// Lists the thumbnail without replacing a size another manifest gave.
			sizes[thumb] = max(sizes[thumb], 0)
		}
	}
	return sizes
}

// ObjectsUsingChunk returns the sorted IDs of the objects that use hash as a chunk or as their
// thumbnail.
func (s *LocalMetadataStore) ObjectsUsingChunk(hash string) []string {
	s.mu.RLock()
	defer s.mu.RUnlock()

	// Also keeps an empty hash from matching every object without a thumbnail.
	if s.engine.chunkRefs[hash] == 0 {
		return nil
	}
	var ids []string
	for id, obj := range s.engine.objects {
		if obj.ThumbnailChunkHash == hash || slices.Contains(obj.ChunkHashes, hash) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}
