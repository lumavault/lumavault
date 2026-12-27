// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Connect
import Foundation

// Progress watched while the server could not take it, sent later with when it was watched so
// the server keeps whichever was watched last. progress-queue.json beside the index, so it goes
// with the person's folder.
public struct ProgressQueue: Sendable {
    public static let fileName = "progress-queue.json"

    struct Report: Codable, Hashable, Sendable {
        var target: PlaybackTarget
        var positionMs: UInt64
        var durationMs: UInt64
        var watchedAt: Date

        // The server marks a title finished at the same point, and counts a watch then.
        var isFinish: Bool {
            durationMs > 0 && positionMs * 100 >= durationMs * LocalPositionStore.finishedPercent
        }
    }

    public let folder: URL

    public init(store: DownloadIndexStore) {
        self.folder = store.folder
    }

    var fileURL: URL {
        folder.appending(path: Self.fileName, directoryHint: .notDirectory)
    }

    // Keeps at most three reports per title, so the watch count still goes up once: the newest,
    // the newest finish, and the newest unfinished one before that finish. The last makes a
    // rewatch of a title the server holds as finished count again, as it would online. Writes
    // only into an existing folder, which the index created with its file protection and backup
    // rule.
    func add(_ report: Report) {
        guard FileManager.default.fileExists(atPath: folder.path) else { return }
        var all = load()
        let forTitle = all.filter { $0.target == report.target } + [report]
        all.removeAll { $0.target == report.target }
        save(all + Self.kept(forTitle))
    }

    static func kept(_ reports: [Report]) -> [Report] {
        let newest = { (reports: [Report]) in reports.max { $0.watchedAt < $1.watchedAt } }
        guard let latest = newest(reports) else { return [] }
        guard let finish = newest(reports.filter(\.isFinish)) else { return [latest] }
        let beforeFinish = newest(reports.filter { !$0.isFinish && $0.watchedAt < finish.watchedAt })
        return [beforeFinish, finish, latest == finish ? nil : latest].compactMap { $0 }
    }

    // Sends the queued reports, or only one title's, oldest first. A report goes once the server
    // takes it or refuses it for good; any other failure keeps it, and the title's later reports,
    // for the next try. Returns whether none of them is left.
    @MainActor
    func send(client: any CinemaLibraryClient, only target: PlaybackTarget? = nil) async -> Bool {
        let pending = load()
            .filter { target == nil || $0.target == target }
            .sorted { $0.watchedAt < $1.watchedAt }
        var kept: Set<PlaybackTarget> = []
        for report in pending {
            guard !Task.isCancelled else { return false }
            // A finish sent after the newer report would be older than it, and the server would
            // drop it without counting the watch.
            guard !kept.contains(report.target) else { continue }
            do {
                _ = try await client.reportProgress(
                    target: report.target,
                    positionMs: report.positionMs,
                    durationMs: report.durationMs,
                    watchedAt: report.watchedAt
                )
                remove(report)
            } catch where Self.isRefusedForGood(error) {
                remove(report)
            } catch {
                kept.insert(report.target)
            }
        }
        return kept.isEmpty
    }

    // As send, but gives up after timeout and leaves what was not sent queued.
    @MainActor
    func send(
        client: any CinemaLibraryClient,
        only target: PlaybackTarget? = nil,
        within timeout: Duration
    ) async -> Bool {
        await withCheckedContinuation { continuation in
            let race = FirstAnswer(continuation)
            let sending = Task { @MainActor in
                await send(client: client, only: target)
            }
            let timer = Task { @MainActor in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled else { return }
                sending.cancel()
                race.answer(false)
            }
            Task { @MainActor in
                let allSent = await sending.value
                timer.cancel()
                race.answer(allSent)
            }
        }
    }

    static func isRefusedForGood(_ error: Error) -> Bool {
        guard let error = error as? ConnectError else { return false }
        return [.notFound, .permissionDenied, .invalidArgument].contains(error.code)
    }

    // A send cut short may still finish after the folder is gone, so nothing is written back then.
    private func remove(_ report: Report) {
        guard FileManager.default.fileExists(atPath: folder.path) else { return }
        save(load().filter { $0 != report })
    }

    func load() -> [Report] {
        guard let data = try? Data(contentsOf: fileURL) else { return [] }
        return (try? JSONDecoder().decode([Report].self, from: data)) ?? []
    }

    private func save(_ reports: [Report]) {
        guard let data = try? JSONEncoder().encode(reports) else { return }
        try? data.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

extension DownloadPlaybackSource {
    public func queueProgress(target: PlaybackTarget, positionMs: UInt64, durationMs: UInt64, watchedAt: Date) {
        ProgressQueue(store: store).add(.init(
            target: target,
            positionMs: positionMs,
            durationMs: durationMs,
            watchedAt: watchedAt
        ))
    }

    public func sendQueuedProgress(
        for target: PlaybackTarget,
        client: any CinemaLibraryClient,
        within timeout: Duration
    ) async -> Bool {
        await ProgressQueue(store: store).send(client: client, only: target, within: timeout)
    }
}
#endif
