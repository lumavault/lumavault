// Package constants holds the downloader's fixed rules and wire names.
package constants

import "time"

// Chunk sizing bounds. These must match sdk/web, the Swift SDK, and
// sdk/testdata/chunk-vectors.json, or identical files stop sharing chunks across clients.
const (
	MinChunkSizeBytes = 4 * 1024 * 1024
	MaxChunkSizeBytes = 64 * 1024 * 1024
	TargetMaxChunks   = 256
)

// Gateway data plane and credentials.
const (
	ChunksPath          = "v1/chunks/"
	AuthorizationHeader = "Authorization"
	BearerPrefix        = "Bearer "
	// MIME type for stored files whose extension says nothing more specific.
	FallbackMimeType = "application/octet-stream"
	// Longest Gateway error body kept in an error message.
	MaxErrorBodyBytes = 1024
)

// Chunk uploads in flight at once for one job, the same as the web SDK default.
const UploadConcurrency = 4

// RPCTimeout bounds each API call, so a hung API cannot stall a job's lease renewal forever.
const RPCTimeout = 30 * time.Second

// Permissions for per-job temp folders, which only the downloader reads.
const JobDirPerm = 0o700

// Path under the API URL where apps/api serves Connect RPCs.
const RPCPrefix = "/api/rpc"
