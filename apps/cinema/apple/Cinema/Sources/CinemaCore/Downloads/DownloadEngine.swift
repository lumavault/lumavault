// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation
import Observation

// Runs a delayed retry and returns a way to cancel it.
public typealias DownloadRetryScheduler = @MainActor (
    _ delay: Duration,
    _ fire: @escaping @MainActor @Sendable () async -> Void
) -> @MainActor () -> Void

extension DownloadEntry {
    // Waiting and downloading entries should have a task, or a retry on its way.
    public var isActive: Bool {
        state == .waiting || state == .downloading
    }
}

// Keeps one task per active download across launches, and the index in step with them.
// Pause, force-quit, reboot, passing failures and the cellular switch all resume through run,
// which starts a new task on the partial asset.
@Observable
@MainActor
public final class DownloadEngine {
    public static let firstRetryDelay: Duration = .seconds(30)
    public static let maxRetryDelay: Duration = .seconds(600)
    public static let progressSaveInterval: TimeInterval = 5
        static let saveFailedMessage = "Couldn't save your downloads list."

    public private(set) var entries: [DownloadEntry] = []
    public private(set) var isIndexUnreadable = false
    public private(set) var errorMessage: String?
    public private(set) var allowsCellular: Bool
    public private(set) var store: DownloadIndexStore?

    private struct TaskRef: Hashable {
        var network: DownloadNetwork
        var taskID: Int
    }

    private let sessions: [DownloadNetwork: any AssetDownloadSession]
    private let settings: DownloadSettings
    private let homeDirectory: URL
    private let now: @MainActor () -> Date
    private let scheduleRetry: DownloadRetryScheduler
    private let keepAsset: @MainActor (URL) -> Void

    @ObservationIgnored private var launching: Task<Void, Never>?
    @ObservationIgnored private var isConnected = false
    // The one task each active entry runs on.
    @ObservationIgnored private var tasks: [String: TaskRef] = [:]
    // Tasks the engine cancelled whose finished event hasn't come yet, by entry ID.
    @ObservationIgnored private var cancelling: [TaskRef: String] = [:]
    // Entries to run once their cancelled task reports in, so two tasks never share an asset.
    @ObservationIgnored private var runAfterCancel: Set<String> = []
    @ObservationIgnored private var starting: Set<String> = []
    // Bumped by pause, stop and delete, so a start that was in flight cancels itself.
    @ObservationIgnored private var attempts: [String: Int] = [:]
    @ObservationIgnored private var bytesBeforeTask: [String: Int64] = [:]
    @ObservationIgnored private var failureCounts: [String: Int] = [:]
    @ObservationIgnored private var retries: [String: @MainActor () -> Void] = [:]
    @ObservationIgnored private var lastProgressSave = Date.distantPast
    // Runs started from session events, kept so tests can wait for them.
    @ObservationIgnored private var spawnedRuns: [Task<Void, Never>] = []

    public init(
        sessions: [any AssetDownloadSession],
        settings: DownloadSettings = DownloadSettings(),
        homeDirectory: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true),
        now: @escaping @MainActor () -> Date = { Date() },
        scheduleRetry: DownloadRetryScheduler? = nil,
        keepAsset: @escaping @MainActor (URL) -> Void = { _ in }
    ) {
        self.sessions = Dictionary(sessions.map { ($0.network, $0) }, uniquingKeysWith: { first, _ in first })
        self.settings = settings
        self.homeDirectory = homeDirectory
        self.now = now
        self.scheduleRetry = scheduleRetry ?? DownloadEngine.sleepThenRun
        self.keepAsset = keepAsset
        self.allowsCellular = settings.allowsCellular
    }

    public var network: DownloadNetwork {
        allowsCellular ? .cellular : .wifiOnly
    }

    public func entry(_ id: String) -> DownloadEntry? {
        entries.first { $0.id == id }
    }

    // MARK: Launch and the person's folder

    // Opens the one person's folder on the device, if there is exactly one, sweeps unlisted
    // assets, then reconnects to the background sessions. Runs once per process.
    public func launch() async {
        if launching == nil {
            launching = Task { await performLaunch() }
        }
        await launching?.value
    }

    // Opens a signed-in person's downloads, launching first if needed.
    public func activate(_ store: DownloadIndexStore) async {
        await launch()
        guard self.store?.folder != store.folder else { return }
        for id in starting {
            attempts[id, default: 0] += 1
        }
        for id in Array(tasks.keys) {
            cancelCurrentTask(id)
        }
        for id in Array(retries.keys) {
            cancelRetry(id)
        }
        open(store)
        await reconnect()
    }

    private func performLaunch() async {
        let userIDs = DownloadIndexStore.userIDs(homeDirectory: homeDirectory)
        if userIDs.count == 1, let store = DownloadIndexStore(userID: userIDs[0], homeDirectory: homeDirectory) {
            open(store)
        }
        if let listed = DownloadIndexStore.listedAssetPaths(homeDirectory: homeDirectory, userIDs: userIDs) {
            let home = homeDirectory
            await Task.detached { _ = DownloadIndexStore.sweepUnlistedAssets(homeDirectory: home, listed: listed) }.value
        }
        await reconnect()
    }

    private func open(_ store: DownloadIndexStore) {
        self.store = store
        tasks = [:]
        starting = []
        failureCounts = [:]
        bytesBeforeTask = [:]
        do {
            entries = try store.load()
            isIndexUnreadable = false
        } catch {
            entries = []
            isIndexUnreadable = true
            return
        }
        markRemovedAssets()
    }

    // A finished download whose asset is gone was deleted in iPhone Storage or not restored.
    private func markRemovedAssets() {
        guard let store else { return }
        var changed = false
        for index in entries.indices where entries[index].state == .downloaded {
            let assetURL = store.assetURL(for: entries[index])
            if assetURL.map({ FileManager.default.fileExists(atPath: $0.path) }) != true {
                entries[index].state = .stopped
                entries[index].stopReason = .removedFromDevice
                changed = true
            }
        }
        if changed {
            save()
        }
    }

    private func reconnect() async {
        if !isConnected {
            isConnected = true
            for session in sessions.values {
                session.connect { [weak self] event in self?.handle(event) }
            }
        }
        for session in sessions.values {
            for task in await session.runningTasks() {
                let ref = TaskRef(network: session.network, taskID: task.taskID)
                guard tasks[task.entryID] != ref, cancelling[ref] == nil else { continue }
                if canAdopt(task.entryID) {
                    adopt(ref, entryID: task.entryID)
                } else {
                    cancel(ref, entryID: task.entryID)
                }
            }
        }
        await moveToCurrentNetwork()
        for entry in entries where entry.isActive {
            await run(entry.id)
        }
    }

    // MARK: Controls

    // Adds a download and starts it at once. A download already listed for the target is
    // deleted first, so the new one starts over.
    public func start(_ entry: DownloadEntry) async throws {
        await launch()
        guard store != nil, !isIndexUnreadable else { throw DownloadEngineError.noDownloadsFolder }
        if let existing = self.entry(entry.id) {
            await delete(existing)
        }
        var fresh = entry
        fresh.state = .waiting
        fresh.stopReason = nil
        fresh.progress = 0
        fresh.bytesDownloaded = 0
        fresh.assetPath = ""
        entries.append(fresh)
        save()
        await run(fresh.id)
    }

    public func pause(_ id: String) {
        guard let index = index(of: id), entries[index].isActive else { return }
        halt(id)
        entries[index].state = .paused
        save()
    }

    public func resume(_ id: String) async {
        guard let index = index(of: id), entries[index].state == .paused else { return }
        entries[index].state = .waiting
        failureCounts[id] = nil
        save()
        await run(id)
    }

    // Stops a download for good with a reason the tab explains.
    public func stop(_ id: String, reason: DownloadStopReason) {
        guard let index = index(of: id), entries[index].state != .downloaded else { return }
        halt(id)
        entries[index].state = .stopped
        entries[index].stopReason = reason
        save()
    }

    // Cancels the task, removes the asset at its saved location, then the entry.
    public func delete(_ entry: DownloadEntry) async {
        guard let store, !isIndexUnreadable else { return }
        halt(entry.id)
        let snapshot = entries
        do {
            _ = try await Task.detached { try store.delete(entry, from: snapshot) }.value
            entries.removeAll { $0.id == entry.id }
            save()
        } catch {
            errorMessage = "Couldn't delete this download."
        }
    }

    // The app came to the front with the server reachable: retry every waiting download now.
    public func retryWaiting() async {
        for entry in entries where entry.isActive && tasks[entry.id] == nil {
            cancelRetry(entry.id)
            failureCounts[entry.id] = nil
            await run(entry.id)
        }
    }

    // Flipping the setting moves every running and waiting download to the other session.
    public func setAllowsCellular(_ allowed: Bool) async {
        guard allowed != allowsCellular else { return }
        settings.allowsCellular = allowed
        allowsCellular = allowed
        await moveToCurrentNetwork()
        await retryWaiting()
    }

    #if DEBUG
    // Adds an entry without starting it, for the debug seed.
    public func seed(_ entry: DownloadEntry) {
        guard store != nil, !isIndexUnreadable, self.entry(entry.id) == nil else { return }
        entries.append(entry)
        save()
    }
    #endif

    // MARK: Running tasks

    private func run(_ id: String) async {
        guard let entry = entry(id), entry.isActive, tasks[id] == nil, !starting.contains(id) else { return }
        if cancelling.values.contains(id) {
            runAfterCancel.insert(id)
            return
        }
        if let expiresAt = entry.expiresAt, now() >= expiresAt {
            stop(id, reason: .expired)
            return
        }
        guard let source = source(for: entry), let session = sessions[network] else { return }
        cancelRetry(id)
        let attempt = (attempts[id] ?? 0) + 1
        attempts[id] = attempt
        starting.insert(id)
        defer { starting.remove(id) }
        let network = network
        do {
            let taskID = try await session.startTask(entryID: id, title: Self.title(entry), source: source)
            let ref = TaskRef(network: network, taskID: taskID)
            guard attempts[id] == attempt, network == self.network, self.entry(id)?.isActive == true else {
                cancel(ref, entryID: id)
                return
            }
            if tasks[id] == nil {
                adopt(ref, entryID: id)
            }
        } catch {
            guard attempts[id] == attempt else { return }
            fail(id, .other)
        }
    }

    private func source(for entry: DownloadEntry) -> DownloadSource? {
        if let assetURL = store?.assetURL(for: entry), FileManager.default.fileExists(atPath: assetURL.path) {
            return .partial(assetURL)
        }
        return entry.sourceURL.map { .remote($0) }
    }

    private func moveToCurrentNetwork() async {
        let moving = tasks.filter { $0.value.network != network }.map(\.key)
        for id in moving {
            cancelCurrentTask(id)
        }
        for id in moving {
            await run(id)
        }
    }

    private func canAdopt(_ id: String) -> Bool {
        tasks[id] == nil && !starting.contains(id) && entry(id)?.isActive == true
    }

    private func adopt(_ ref: TaskRef, entryID: String) {
        tasks[entryID] = ref
        bytesBeforeTask[entryID] = entry(entryID)?.bytesDownloaded ?? 0
    }

    private func cancel(_ ref: TaskRef, entryID: String) {
        cancelling[ref] = entryID
        sessions[ref.network]?.cancelTask(ref.taskID)
    }

    private func cancelCurrentTask(_ id: String) {
        guard let ref = tasks.removeValue(forKey: id) else { return }
        cancel(ref, entryID: id)
    }

    // Ends everything in flight for an entry: its task, a pending retry and a start under way.
    private func halt(_ id: String) {
        attempts[id, default: 0] += 1
        cancelCurrentTask(id)
        cancelRetry(id)
        runAfterCancel.remove(id)
        failureCounts[id] = nil
    }

    private func cancelRetry(_ id: String) {
        retries.removeValue(forKey: id)?()
    }

    // MARK: Session events

    private func handle(_ event: DownloadTaskEvent) {
        let ref = TaskRef(network: event.network, taskID: event.taskID)
        let id = event.entryID
        if let cancelledEntry = cancelling[ref] {
            if case .finished = event.kind {
                cancelling[ref] = nil
                if !cancelling.values.contains(cancelledEntry), runAfterCancel.remove(cancelledEntry) != nil {
                    spawnRun(cancelledEntry)
                }
            }
            return
        }
        guard index(of: id) != nil else {
            if case .finished = event.kind { return }
            cancel(ref, entryID: id)
            return
        }
        if tasks[id] != ref {
            guard canAdopt(id) else {
                if case .finished = event.kind { return }
                cancel(ref, entryID: id)
                return
            }
            adopt(ref, entryID: id)
        }

        switch event.kind {
        case .location(let url):
            saveLocation(url, for: id)
        case .progress(let fraction, let bytesReceived):
            updateProgress(id, fraction: fraction, bytesReceived: bytesReceived)
        case .finished(nil):
            tasks[id] = nil
            finish(id)
        case .finished(let failure?):
            tasks[id] = nil
            fail(id, failure)
        }
    }

    private func saveLocation(_ url: URL, for id: String) {
        guard let index = index(of: id), let path = store?.relativeAssetPath(for: url),
              entries[index].assetPath != path else { return }
        entries[index].assetPath = path
        save()
    }

    private func updateProgress(_ id: String, fraction: Double, bytesReceived: Int64) {
        guard let index = index(of: id) else { return }
        entries[index].progress = min(max(fraction, 0), 1)
        entries[index].bytesDownloaded = (bytesBeforeTask[id] ?? 0) + bytesReceived
        failureCounts[id] = nil
        if entries[index].state == .waiting {
            entries[index].state = .downloading
            save()
        } else if now().timeIntervalSince(lastProgressSave) >= Self.progressSaveInterval {
            save()
        }
    }

    private func finish(_ id: String) {
        guard let index = index(of: id) else { return }
        entries[index].state = .downloaded
        entries[index].stopReason = nil
        entries[index].progress = 1
        save()
        if let assetURL = store?.assetURL(for: entries[index]) {
            keepAsset(assetURL)
        }
    }

    private func fail(_ id: String, _ failure: DownloadFailure) {
        guard let index = index(of: id), entries[index].isActive else { return }
        if let expiresAt = entries[index].expiresAt, now() >= expiresAt {
            stop(id, reason: .expired)
            return
        }
        switch failure {
        case .diskFull:
            stop(id, reason: .fullDisk)
        case .cancelled:
            // Cancelled by the system, as after a force-quit: resume straight away.
            markWaiting(index)
            spawnRun(id)
        case .other:
            markWaiting(index)
            scheduleBackoff(id)
        }
    }

    private func spawnRun(_ id: String) {
        spawnedRuns.append(Task { await run(id) })
    }

    // Waits for runs that session events started.
    func settle() async {
        while !spawnedRuns.isEmpty {
            await spawnedRuns.removeFirst().value
        }
    }

    private func markWaiting(_ index: Int) {
        guard entries[index].state != .waiting else { return }
        entries[index].state = .waiting
        save()
    }

    private func scheduleBackoff(_ id: String) {
        let count = (failureCounts[id] ?? 0) + 1
        failureCounts[id] = count
        cancelRetry(id)
        retries[id] = scheduleRetry(Self.retryDelay(afterFailures: count)) { [weak self] in
            guard let self else { return }
            self.retries[id] = nil
            await self.run(id)
        }
    }

    // 30 seconds, doubling after each failure in a row, at most 10 minutes.
    public static func retryDelay(afterFailures count: Int) -> Duration {
        let doublings = min(max(count - 1, 0), 10)
        return min(firstRetryDelay * (1 << doublings), maxRetryDelay)
    }

    // MARK: Helpers

    private func index(of id: String) -> Int? {
        entries.firstIndex { $0.id == id }
    }

    private func save() {
        guard let store, !isIndexUnreadable else { return }
        do {
            try store.save(entries)
            lastProgressSave = now()
            errorMessage = nil
        } catch {
            errorMessage = Self.saveFailedMessage
        }
    }

    static func title(_ entry: DownloadEntry) -> String {
        switch entry.details.title {
        case .movie(let movie):
            return movie.title
        case .episode(let series, let episode):
            return "\(series.title) \(CinemaFormatting.episodeCode(season: episode.seasonNumber, episode: episode.episodeNumber))"
        }
    }

    private static func sleepThenRun(
        _ delay: Duration,
        _ fire: @escaping @MainActor @Sendable () async -> Void
    ) -> @MainActor () -> Void {
        let task = Task { @MainActor in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await fire()
        }
        return { task.cancel() }
    }
}

public enum DownloadEngineError: Error, Equatable {
    case noDownloadsFolder
}
#endif
