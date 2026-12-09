package ticket

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"
)

// ManifestHash binds an upload ticket to one commit. It is the lowercase hex SHA-256 of
// {"size":N,"chunk":N,"thumb":"hash or empty","chunks":["hash",...]} with no spaces, matching
// sdk/testdata/manifest-vectors.json and the API minter.
func ManifestHash(sizeBytes uint64, chunkSizeBytes uint32, thumbnailChunkHash string, chunkHashes []string) string {
	var b strings.Builder
	b.WriteString(`{"size":`)
	b.WriteString(strconv.FormatUint(sizeBytes, 10))
	b.WriteString(`,"chunk":`)
	b.WriteString(strconv.FormatUint(uint64(chunkSizeBytes), 10))
	b.WriteString(`,"thumb":`)
	writeJSONString(&b, thumbnailChunkHash)
	b.WriteString(`,"chunks":[`)
	for i, h := range chunkHashes {
		if i > 0 {
			b.WriteByte(',')
		}
		writeJSONString(&b, h)
	}
	b.WriteString(`]}`)
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

// writeJSONString quotes s. Valid hashes are plain hex, so escaping only matters for requests
// that fail validation anyway; it keeps the input unambiguous until then.
func writeJSONString(b *strings.Builder, s string) {
	q, _ := json.Marshal(s)
	b.Write(q)
}
