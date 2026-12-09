import CryptoKit
import Foundation

/// Hashes the manifest an upload ticket is bound to: the lowercase hex SHA-256 of
/// {"size":N,"chunk":N,"thumb":"hash or empty","chunks":["hash",...]} with no spaces, matching
/// the Gateway and sdk/testdata/manifest-vectors.json. Hashes are lowercase hex, so they need no
/// JSON escaping.
func manifestHash(sizeBytes: UInt64, chunkSizeBytes: Int, thumbnailChunkHash: String, chunkHashes: [String]) -> String {
    let chunks = chunkHashes.map { "\"\($0)\"" }.joined(separator: ",")
    let json = #"{"size":\#(sizeBytes),"chunk":\#(chunkSizeBytes),"thumb":"\#(thumbnailChunkHash)","chunks":[\#(chunks)]}"#
    return SHA256.hash(data: Data(json.utf8)).lowercaseHex
}
