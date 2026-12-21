// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import AVFoundation
import Foundation

// Where a download task fetches from: the master link, or the partial asset already on disk.
public enum DownloadSource: Equatable, Sendable {
    case remote(URL)
    case partial(URL)

    public var url: URL {
        switch self {
        case .remote(let url), .partial(let url):
            return url
        }
    }
}

// How a download task ended without finishing.
public enum DownloadFailure: Equatable, Sendable {
    case cancelled
    case diskFull
    // HTTP 404: an object or playlist the link names is gone, as after a file swap.
    case notFound
    // Anything else: the server can't be reached, a server error, a timeout.
    case other

    public init(error: any Error) {
        let error = error as NSError
        if error.domain == NSURLErrorDomain, error.code == NSURLErrorCancelled {
            self = .cancelled
        } else if Self.isDiskFull(error) {
            self = .diskFull
        } else if Self.isNotFound(error) {
            self = .notFound
        } else {
            self = .other
        }
    }

    private static func isDiskFull(_ error: NSError) -> Bool {
        switch (error.domain, error.code) {
        case (AVFoundationErrorDomain, AVError.Code.diskFull.rawValue),
             (NSPOSIXErrorDomain, Int(ENOSPC)),
             (NSCocoaErrorDomain, NSFileWriteOutOfSpaceError):
            return true
        default:
            guard let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError else { return false }
            return isDiskFull(underlying)
        }
    }

    // HLS downloads report an HTTP 404 as CoreMedia error -12938, often under an AVFoundation error.
    private static func isNotFound(_ error: NSError) -> Bool {
        if error.domain == coreMediaErrorDomain, error.code == httpNotFoundCode {
            return true
        }
        guard let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError else { return false }
        return isNotFound(underlying)
    }

    static let coreMediaErrorDomain = "CoreMediaErrorDomain"
    static let httpNotFoundCode = -12938
}

public struct RunningDownloadTask: Equatable, Sendable {
    public var taskID: Int
    public var entryID: String

    public init(taskID: Int, entryID: String) {
        self.taskID = taskID
        self.entryID = entryID
    }
}

public struct DownloadTaskEvent: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case location(URL)
        case progress(fraction: Double, bytesReceived: Int64)
        // Nil failure means the asset finished.
        case finished(DownloadFailure?)
    }

    public var network: DownloadNetwork
    public var taskID: Int
    public var entryID: String
    public var kind: Kind

    public init(network: DownloadNetwork, taskID: Int, entryID: String, kind: Kind) {
        self.network = network
        self.taskID = taskID
        self.entryID = entryID
        self.kind = kind
    }
}

// One background download session. The app uses SystemDownloadSession; tests use a fake.
@MainActor
public protocol AssetDownloadSession: AnyObject {
    var network: DownloadNetwork { get }
    // Creates the system session, which then also delivers events from earlier launches.
    func connect(onEvent: @escaping @MainActor (DownloadTaskEvent) -> Void)
    func runningTasks() async -> [RunningDownloadTask]
    func startTask(entryID: String, title: String, source: DownloadSource) async throws -> Int
    // Cancelling keeps what was fetched; the task still reports finished(.cancelled).
    func cancelTask(_ taskID: Int)
}

// A variant in a master playlist, as the engine weighs it.
public struct DownloadVariantCandidate: Equatable, Sendable {
    public var channelCount: Int
    public var peakBitRate: Double

    public init(channelCount: Int, peakBitRate: Double) {
        self.channelCount = channelCount
        self.peakBitRate = peakBitRate
    }

    // StartDownload lists only variants the device plays; prefer surround audio, then quality.
    public static func preferredIndex(_ candidates: [DownloadVariantCandidate]) -> Int? {
        candidates.indices.max { lhs, rhs in
            let a = candidates[lhs]
            let b = candidates[rhs]
            return (a.channelCount, a.peakBitRate) < (b.channelCount, b.peakBitRate)
        }
    }
}
#endif
