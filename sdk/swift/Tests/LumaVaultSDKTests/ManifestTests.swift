import Foundation
import Testing

@testable import LumaVaultSDK

/// The cross-SDK manifest hash vectors in sdk/testdata/manifest-vectors.json.
struct ManifestVector: Decodable, CustomTestStringConvertible {
    let name: String
    let sizeBytes: UInt64
    let chunkSizeBytes: Int
    let thumbnailChunkHash: String
    let chunkHashes: [String]
    let manifestHash: String

    var testDescription: String { name }

    static let all: [ManifestVector] = {
        struct File: Decodable { let vectors: [ManifestVector] }
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .appendingPathComponent("../../../testdata/manifest-vectors.json")
            .standardizedFileURL
        // Force unwraps are fine here: a broken fixture should fail the whole test run loudly.
        return try! JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
    }()
}

@Suite struct ManifestTests {
    @Test(arguments: ManifestVector.all)
    func matchesSharedVector(_ v: ManifestVector) {
        let hash = manifestHash(
            sizeBytes: v.sizeBytes, chunkSizeBytes: v.chunkSizeBytes,
            thumbnailChunkHash: v.thumbnailChunkHash, chunkHashes: v.chunkHashes
        )
        #expect(hash == v.manifestHash)
    }

    @Test func preparedUploadHashesItsOwnPlanWithNoThumbnail() async throws {
        let url = FileManager.default.temporaryDirectory.appending(component: UUID().uuidString)
        try ChunkVectors.patternBytes(count: 9 * 1024 * 1024).write(to: url)
        // Nothing listens on port 1, so any network call would fail.
        let client = LumaVaultClient(baseURL: URL(string: "http://127.0.0.1:1")!)
        let prepared = try await client.prepareUpload(fileURL: url)
        #expect(prepared.chunkHashes.count == 3)
        #expect(prepared.manifestHash == manifestHash(
            sizeBytes: prepared.sizeBytes, chunkSizeBytes: prepared.chunkSizeBytes,
            thumbnailChunkHash: "", chunkHashes: prepared.chunkHashes
        ))
    }
}
