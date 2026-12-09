import Foundation

/// A committed object's manifest, as stored by the gateway.
public typealias ObjectMetadata = Lumavault_V1_ObjectMetadata

/// Which app an object belongs to.
public typealias Namespace = Lumavault_V1_Namespace

/// A file's chunk plan and manifest hash, computed with no network calls. Ask the app's API for
/// an upload ticket bound to manifestHash, then pass this to upload unchanged.
public struct PreparedUpload: Sendable, Equatable {
    public let fileURL: URL
    /// Lowercase hex SHA-256 of the manifest that upload will commit.
    public let manifestHash: String
    let plan: ChunkPlan

    public var sizeBytes: UInt64 { plan.sizeBytes }
    public var chunkSizeBytes: Int { plan.chunkSizeBytes }
    /// Lowercase hex SHA-256 of the whole file.
    public var sha256Digest: String { plan.sha256Digest }
    /// Lowercase hex SHA-256 of each chunk, in order.
    public var chunkHashes: [String] { plan.chunkHashes }
}

public struct UploadProgress: Sendable, Equatable {
    /// prepareUpload reports hashing; upload reports uploading.
    public enum Phase: Sendable, Equatable {
        case hashing
        case uploading
    }

    public let phase: Phase
    public let loaded: UInt64
    public let total: UInt64
    /// loaded / total as a number from 0 to 100.
    public let percentage: Double

    init(phase: Phase, loaded: UInt64, total: UInt64) {
        self.phase = phase
        self.loaded = loaded
        self.total = total
        self.percentage = total == 0 ? 100 : Double(loaded) / Double(total) * 100
    }
}

/// The committed object plus a URL that streams it.
public struct UploadResult: Sendable {
    public let object: ObjectMetadata
    public let url: URL
}

public struct ListPage: Sendable {
    public let objects: [ObjectMetadata]
    /// Pass to the next list call. Nil on the last page.
    public let cursor: String?
    public let hasMore: Bool
}
