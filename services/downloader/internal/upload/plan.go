package upload

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Plan is the manifest CommitObject needs, computed locally before any network call.
type Plan struct {
	SizeBytes      int64
	ChunkSizeBytes int64
	// Lowercase hex SHA-256 of the whole file.
	SHA256Digest string
	// Lowercase hex SHA-256 of each chunk, in order.
	ChunkHashes []string
}

// ManifestHash is the hash an upload ticket is bound to: the lowercase hex SHA-256 of
// {"size":N,"chunk":N,"thumb":"","chunks":["hash",...]} with no spaces, matching the Gateway and
// sdk/testdata/manifest-vectors.json. Downloads carry no thumbnail.
func (p Plan) ManifestHash() string {
	return manifestHash(p.SizeBytes, p.ChunkSizeBytes, "", p.ChunkHashes)
}

func manifestHash(sizeBytes, chunkSizeBytes int64, thumbnailChunkHash string, chunkHashes []string) string {
	var b strings.Builder
	b.WriteString(`{"size":`)
	b.WriteString(strconv.FormatInt(sizeBytes, 10))
	b.WriteString(`,"chunk":`)
	b.WriteString(strconv.FormatInt(chunkSizeBytes, 10))
	// Hashes are plain lowercase hex, so they need no JSON escaping.
	b.WriteString(`,"thumb":"` + thumbnailChunkHash + `","chunks":[`)
	for i, h := range chunkHashes {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(`"` + h + `"`)
	}
	b.WriteString(`]}`)
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

// ChunkLength is the size of chunk i, shorter for the last one.
func (p Plan) ChunkLength(i int) int64 {
	return min(p.ChunkSizeBytes, p.SizeBytes-int64(i)*p.ChunkSizeBytes)
}

// ChunkSizeFor starts at 4 MiB and doubles until the file fits in at most 256 chunks, capped
// at 64 MiB. It is deterministic so the same file always yields the same chunks.
func ChunkSizeFor(sizeBytes int64) int64 {
	size := int64(constants.MinChunkSizeBytes)
	for size < constants.MaxChunkSizeBytes && size*constants.TargetMaxChunks < sizeBytes {
		size *= 2
	}
	return size
}

// PlanFile hashes the file and each chunk in one sequential pass, streaming from disk so
// multi-gigabyte files never sit in memory. hashed, when set, hears the size of each chunk once
// it is hashed.
func PlanFile(path string, hashed func(bytes int64)) (Plan, error) {
	f, err := os.Open(path)
	if err != nil {
		return Plan{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return Plan{}, err
	}
	size := info.Size()
	if size == 0 {
		return Plan{}, errors.New("empty files cannot be uploaded")
	}

	plan := Plan{SizeBytes: size, ChunkSizeBytes: ChunkSizeFor(size)}
	fileHash := sha256.New()
	for pos := int64(0); pos < size; pos += plan.ChunkSizeBytes {
		chunkHash := sha256.New()
		n := plan.ChunkLength(len(plan.ChunkHashes))
		if _, err := io.CopyN(io.MultiWriter(fileHash, chunkHash), f, n); err != nil {
			return Plan{}, fmt.Errorf("read %s at %d: %w", path, pos, err)
		}
		plan.ChunkHashes = append(plan.ChunkHashes, hex.EncodeToString(chunkHash.Sum(nil)))
		if hashed != nil {
			hashed(n)
		}
	}
	plan.SHA256Digest = hex.EncodeToString(fileHash.Sum(nil))
	return plan, nil
}
