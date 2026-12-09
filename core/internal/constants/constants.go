// Package constants defines shared storage invariants across LumaVault Go packages.
package constants

import "time"

const (
	// MaxChunkSizeBytes is the maximum allowed size (64 MiB) for a single content-addressed chunk.
	MaxChunkSizeBytes = 64 << 20

	// SHA256HexLen is the exact character length of a lowercase hex-encoded SHA-256 digest.
	SHA256HexLen = 64

	// MinGCGracePeriod is the shortest chunk GC grace the Gateway accepts. A commit renews its
	// chunks' lease before checking them, and a stalled chunk upload keeps its temp file, only
	// while GC never removes anything younger than this.
	MinGCGracePeriod = time.Hour
)
