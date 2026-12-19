// Download code runs on iPhone and iPad only.
#if os(iOS)
import AVFoundation
import Foundation

// One AVAssetDownloadURLSession background session. The Wi-Fi only session refuses
// cellular, Personal Hotspot (expensive) and Low Data Mode (constrained) networks.
@MainActor
public final class SystemDownloadSession: NSObject, AssetDownloadSession {
    public let network: DownloadNetwork
    private var session: AVAssetDownloadURLSession?
    private var tasks: [Int: URLSessionTask] = [:]
    private var onEvent: (@MainActor (DownloadTaskEvent) -> Void)?
    // iOS hands this over when it wakes the app for this session's events.
    var backgroundCompletion: (() -> Void)?

    public init(network: DownloadNetwork) {
        self.network = network
    }

    public func connect(onEvent: @escaping @MainActor (DownloadTaskEvent) -> Void) {
        guard session == nil else { return }
        self.onEvent = onEvent
        let configuration = URLSessionConfiguration.background(withIdentifier: network.sessionIdentifier)
        let allowsCellular = network == .cellular
        configuration.allowsCellularAccess = allowsCellular
        configuration.allowsExpensiveNetworkAccess = allowsCellular
        configuration.allowsConstrainedNetworkAccess = allowsCellular
        configuration.sessionSendsLaunchEvents = true
        session = AVAssetDownloadURLSession(
            configuration: configuration,
            assetDownloadDelegate: self,
            delegateQueue: .main
        )
    }

    public func runningTasks() async -> [RunningDownloadTask] {
        guard let session else { return [] }
        let all = await session.allTasks
        var running: [RunningDownloadTask] = []
        for task in all where task.state == .running || task.state == .suspended {
            guard let entryID = task.taskDescription else { continue }
            tasks[task.taskIdentifier] = task
            running.append(RunningDownloadTask(taskID: task.taskIdentifier, entryID: entryID))
        }
        return running
    }

    public func startTask(entryID: String, title: String, source: DownloadSource) async throws -> Int {
        guard let session else { throw DownloadEngineError.noDownloadsFolder }
        let url: URL
        switch source {
        case .remote(let remote):
            url = remote
        case .partial(let partial):
            url = partial
        }
        let task = try await Self.makeTask(session: session, url: url, title: title)
        task.taskDescription = entryID
        tasks[task.taskIdentifier] = task
        task.resume()
        return task.taskIdentifier
    }

    public func cancelTask(_ taskID: Int) {
        tasks[taskID]?.cancel()
    }

    // Finished assets are important and never expire, so iOS doesn't purge them for space.
    public static func keepUntilDeleted(_ assetURL: URL) {
        let policy = AVMutableAssetDownloadStorageManagementPolicy()
        policy.priority = .important
        policy.expirationDate = .distantFuture
        AVAssetDownloadStorageManager.shared().setStorageManagementPolicy(policy, for: assetURL)
    }

    // Asks for the preferred variant and every audio and subtitle option, forced-only included.
    private nonisolated static func makeTask(
        session: AVAssetDownloadURLSession,
        url: URL,
        title: String
    ) async throws -> AVAssetDownloadTask {
        let asset = AVURLAsset(url: url)
        let (variants, preferred) = try await asset.load(.variants, .preferredMediaSelection)
        let audible = try await asset.loadMediaSelectionGroup(for: .audible)
        let legible = try await asset.loadMediaSelectionGroup(for: .legible)

        let configuration = AVAssetDownloadConfiguration(asset: asset, title: title)
        let audioOptions = audible?.options ?? []
        let candidates = variants.map { variant in
            DownloadVariantCandidate(
                channelCount: audioOptions.compactMap {
                    variant.audioAttributes?.renditionSpecificAttributes(for: $0)?.channelCount
                }.max() ?? 0,
                peakBitRate: variant.peakBitRate ?? variant.averageBitRate ?? 0
            )
        }
        if let index = DownloadVariantCandidate.preferredIndex(candidates) {
            configuration.primaryContentConfiguration.variantQualifiers = [
                AVAssetVariantQualifier(variant: variants[index]),
            ]
        }

        var selections: [AVMediaSelection] = []
        for group in [audible, legible].compactMap({ $0 }) {
            for option in group.options {
                guard let selection = preferred.mutableCopy() as? AVMutableMediaSelection else { continue }
                selection.select(option, in: group)
                selections.append(selection)
            }
        }
        configuration.primaryContentConfiguration.mediaSelections = selections.isEmpty ? [preferred] : selections
        return session.makeAssetDownloadTask(downloadConfiguration: configuration)
    }

    private func send(_ task: URLSessionTask, _ kind: DownloadTaskEvent.Kind) {
        guard let entryID = task.taskDescription else { return }
        // Tasks from an earlier launch can report in before runningTasks lists them.
        if case .finished = kind {
            tasks[task.taskIdentifier] = nil
        } else {
            tasks[task.taskIdentifier] = task
        }
        onEvent?(DownloadTaskEvent(network: network, taskID: task.taskIdentifier, entryID: entryID, kind: kind))
    }
}

extension SystemDownloadSession: AVAssetDownloadDelegate {
    public nonisolated func urlSession(
        _ session: URLSession,
        assetDownloadTask: AVAssetDownloadTask,
        willDownloadTo location: URL
    ) {
        MainActor.assumeIsolated { send(assetDownloadTask, .location(location)) }
    }

    public nonisolated func urlSession(
        _ session: URLSession,
        assetDownloadTask: AVAssetDownloadTask,
        didFinishDownloadingTo location: URL
    ) {
        MainActor.assumeIsolated { send(assetDownloadTask, .location(location)) }
    }

    public nonisolated func urlSession(
        _ session: URLSession,
        assetDownloadTask: AVAssetDownloadTask,
        didLoad timeRange: CMTimeRange,
        totalTimeRangesLoaded loadedTimeRanges: [NSValue],
        timeRangeExpectedToLoad: CMTimeRange
    ) {
        let expected = timeRangeExpectedToLoad.duration.seconds
        let loaded = loadedTimeRanges.reduce(0) { $0 + $1.timeRangeValue.duration.seconds }
        let fraction = expected > 0 ? loaded / expected : 0
        let bytes = assetDownloadTask.countOfBytesReceived
        MainActor.assumeIsolated {
            send(assetDownloadTask, .progress(fraction: fraction, bytesReceived: bytes))
        }
    }

    public nonisolated func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: (any Error)?
    ) {
        let failure = error.map(DownloadFailure.init(error:))
        MainActor.assumeIsolated {
            send(task, .finished(failure))
        }
    }

    public nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        MainActor.assumeIsolated {
            backgroundCompletion?()
            backgroundCompletion = nil
        }
    }
}

extension DownloadEngine {
    public static let systemSessions = DownloadNetwork.allCases.map { SystemDownloadSession(network: $0) }

    public static let shared = DownloadEngine(
        sessions: systemSessions,
        keepAsset: { SystemDownloadSession.keepUntilDeleted($0) }
    )

    // Called from the app delegate when iOS wakes the app for a session's events.
    public static func handleBackgroundEvents(identifier: String, completion: @escaping () -> Void) {
        guard let session = systemSessions.first(where: { $0.network.sessionIdentifier == identifier }) else {
            completion()
            return
        }
        session.backgroundCompletion = completion
        Task { await shared.launch() }
    }
}
#endif
