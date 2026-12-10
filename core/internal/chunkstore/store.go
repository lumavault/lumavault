package chunkstore

import (
	"context"
	"errors"
	"io"
	"time"
)

const (
	// StreamBufferSize is the buffer size (32 KiB) used when streaming chunk uploads to disk.
	StreamBufferSize int = 32 << 10

	// SweepGuardMinChunks is how many chunks one GC sweep may delete before the share guard
	// applies, so small stores can still empty out without an override.
	SweepGuardMinChunks = 100
	// SweepGuardMaxPercent is the largest share of all stored chunks one GC sweep may delete
	// once it deletes more than SweepGuardMinChunks.
	SweepGuardMaxPercent = 50
)

var (
	// ErrChunkNotFound is returned when a requested SHA-256 chunk does not exist in the store.
	ErrChunkNotFound = errors.New("chunkstore: chunk not found")
	// ErrInvalidHash is returned when a hash is not a valid 64-character lowercase hex SHA-256 digest.
	ErrInvalidHash = errors.New("chunkstore: invalid sha256 hex digest")
	// ErrHashMismatch is returned when a streamed payload's computed SHA-256 does not match the expected hash.
	ErrHashMismatch = errors.New("chunkstore: payload sha256 digest mismatch")
	// ErrChunkTooLarge is returned when a streamed chunk exceeds MaxChunkSizeBytes (64 MiB).
	ErrChunkTooLarge = errors.New("chunkstore: chunk exceeds maximum size of 64 MiB")
	// ErrInvalidRange is returned when a sub-chunk byte range is negative or exceeds the chunk size.
	ErrInvalidRange = errors.New("chunkstore: invalid byte range")
	// ErrSweepRefused is returned when a GC sweep's approve check refuses its plan. Nothing is deleted.
	ErrSweepRefused = errors.New("chunkstore: gc sweep refused")
	// ErrNoReferencedChunks marks a sweep SweepGuard refused because it would delete chunks while
	// no chunk is referenced. It is always wrapped together with ErrSweepRefused.
	ErrNoReferencedChunks = errors.New("no stored chunk is referenced by any object")
	// ErrSweepTooLarge marks a sweep SweepGuard refused because it would delete too large a share
	// of all chunks. It is always wrapped together with ErrSweepRefused.
	ErrSweepTooLarge = errors.New("sweep too large")
)

// SweepPlan counts what one GC sweep found before it deletes anything.
type SweepPlan struct {
	// TotalChunks is every chunk in the store, including those still inside the grace period.
	TotalChunks int
	// ReferencedChunks is how many chunks at least one object manifest still uses.
	ReferencedChunks int
	// DeleteChunks is how many unreferenced chunks are older than the grace period.
	DeleteChunks int
	// DeleteBytes is the total size of the chunks counted in DeleteChunks.
	DeleteBytes int64
}

// ChunkStore defines the pluggable Data Plane contract for content-addressed single-chunk storage.
// Implementations store immutable blobs keyed by their lowercase hex-encoded SHA-256 digest.
type ChunkStore interface {
	// PutChunk streams raw bytes from r in 32 KiB buffers, computes the SHA-256 digest on the fly,
	// enforces MaxChunkSizeBytes, verifies the digest matches hash, persists the chunk atomically,
	// and updates its modification time (mtime) to reset the garbage collection grace lease.
	PutChunk(ctx context.Context, hash string, r io.Reader) (int64, error)

	// GetChunk opens a full chunk stream by its SHA-256 hash and returns the reader and byte size.
	GetChunk(ctx context.Context, hash string) (io.ReadCloser, int64, error)

	// ReadChunkRange reads a sub-chunk byte range [offset, offset+length) without loading the
	// entire chunk into memory.
	ReadChunkRange(ctx context.Context, hash string, offset int64, length int64) (io.ReadCloser, error)

	// HasChunks checks which of the candidate SHA-256 hashes are missing from the store, preserving
	// input order and deduplicating repeated hashes. For every chunk that already exists, HasChunks
	// refreshes its mtime so resumed/deduplicated uploads receive a fresh GC grace window.
	HasChunks(ctx context.Context, hashes []string) ([]string, error)

	// StatChunks returns a map of hash -> byte size for all requested chunks, or returns
	// ErrChunkNotFound if any requested chunk does not exist.
	StatChunks(ctx context.Context, hashes []string) (map[string]int64, error)

	// DeleteChunk removes a chunk by its SHA-256 hash. It is idempotent if the chunk is already absent.
	DeleteChunk(ctx context.Context, hash string) error

	// PlanSweep counts what GarbageCollect with the same isReferenced and gracePeriod would
	// delete, without deleting anything.
	PlanSweep(ctx context.Context, isReferenced func(hash string) (bool, error), gracePeriod time.Duration) (SweepPlan, error)

	// GarbageCollect first scans every stored chunk, checking each via isReferenced(hash), and
	// passes the resulting SweepPlan to approve. If approve returns an error, nothing is deleted
	// and the error is returned. Otherwise every unreferenced chunk whose mtime is older than
	// gracePeriod is deleted, along with stale temporary staging files older than gracePeriod.
	// Returns the number of deleted files.
	GarbageCollect(ctx context.Context, isReferenced func(hash string) (bool, error), gracePeriod time.Duration, approve func(SweepPlan) error) (int, error)
}
