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
    static let deleteFailedMessage = "Couldn't delete this download."

    public internal(set) var entries: [DownloadEntry] = []
    public internal(set) var isIndexUnreadable = false
    public internal(set) var errorMessage: String?
    public internal(set) var allowsCellular: Bool
    public internal(set) var store: DownloadIndexStore?
    // Bumped each time a folder is opened, including reopening the same one after its
    // downloads were deleted, so work begun before then can tell it is stale.
    @ObservationIgnored public internal(set) var openCount = 0

    struct TaskRef: Hashable {
        var network: DownloadNetwork
        var taskID: Int
    }

    let sessions: [DownloadNetwork: any AssetDownloadSession]
    let settings: DownloadSettings
    let homeDirectory: URL
    let now: @MainActor () -> Date
    let scheduleRetry: DownloadRetryScheduler
    let keepAsset: @MainActor (URL) -> Void

    @ObservationIgnored var launching: Task<Void, Never>?
    @ObservationIgnored var isConnected = false
    // The one task each active entry runs on.
    @ObservationIgnored var tasks: [String: TaskRef] = [:]
    struct CancelledTask {
        var entryID: String
        // Pause, stop and the cellular switch keep the partial asset, so its location matters.
        // Delete and a person switch don't, and a late location must not reach a new entry.
        var keepsLocation: Bool
    }

    // Tasks the engine cancelled whose finished event hasn't come yet.
    @ObservationIgnored var cancelling: [TaskRef: CancelledTask] = [:]
    // Entries to run once their cancelled task reports in, so two tasks never share an asset.
    @ObservationIgnored var runAfterCancel: Set<String> = []
    @ObservationIgnored var starting: Set<String> = []
    // Entries whose asset is being removed; nothing may start a task for them meanwhile.
    @ObservationIgnored var deleting: Set<String> = []
    // Bumped by pause, stop and delete, so a start that was in flight cancels itself.
    @ObservationIgnored var attempts: [String: Int] = [:]
    // Bytes saved before a task's own count began. Unknown for tasks from an earlier launch,
    // whose count already includes some of the saved bytes, until their first progress.
    @ObservationIgnored var bytesBeforeTask: [String: Int64] = [:]
    @ObservationIgnored var failureCounts: [String: Int] = [:]
    // Not-found failures in a row. The first retries at once; from the second the object counts
    // as missing, for onMissingObject or, when iOS woke the app in the background, the next
    // foreground check to confirm.
    @ObservationIgnored var notFoundCounts: [String: Int] = [:]
    // Set by FileChangeCheck while someone is signed in.
    @ObservationIgnored public var onMissingObject: (@MainActor (String) -> Void)?
    @ObservationIgnored var retries: [String: @MainActor () -> Void] = [:]
    @ObservationIgnored var lastProgressSave = Date.distantPast
    // Runs started from session events, kept until done so tests can wait for them.
    @ObservationIgnored var spawnedRuns: [UUID: Task<Void, Never>] = [:]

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

    // Opens the one person's folder on the device, if there is exactly one, sweeps its unused
    // saved seasons and unlisted assets, then reconnects to the background sessions. Runs once
    // per process.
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
            cancelCurrentTask(id, keepsLocation: false)
        }
        for id in Array(retries.keys) {
            cancelRetry(id)
        }
        open(store)
        await reconnect()
    }

    func performLaunch() async {
        let userIDs = DownloadIndexStore.userIDs(homeDirectory: homeDirectory)
        if userIDs.count == 1, let store = DownloadIndexStore(userID: userIDs[0], homeDirectory: homeDirectory) {
            open(store)
        }
        if let store, !isIndexUnreadable {
            let saved = SavedSeasonStore(store: store)
            let entries = entries
            await Task.detached { saved.sweep(entries: entries) }.value
        }
        if let listed = DownloadIndexStore.listedAssetPaths(homeDirectory: homeDirectory, userIDs: userIDs) {
            let home = homeDirectory
            await Task.detached { _ = DownloadIndexStore.sweepUnlistedAssets(homeDirectory: home, listed: listed) }.value
        }
        await reconnect()
    }

    func open(_ store: DownloadIndexStore) {
        self.store = store
        openCount += 1
        tasks = [:]
        starting = []
        failureCounts = [:]
        notFoundCounts = [:]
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

    // A finished download whose asset is gone was deleted in iPhone Storage or not restored. One
    // with no saved location may still have its video, so it doesn't claim that.
    func markRemovedAssets() {
        guard let store else { return }
        var changed = false
        for index in entries.indices where entries[index].state == .downloaded {
            let assetURL = store.assetURL(for: entries[index])
            if assetURL.map({ FileManager.default.fileExists(atPath: $0.path) }) != true {
                entries[index].state = .stopped
                entries[index].stopReason = assetURL == nil ? .notSaved : .removedFromDevice
                changed = true
            }
        }
        if changed {
            save()
        }
    }

    func reconnect() async {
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
                    adopt(ref, entryID: task.entryID, isNew: false)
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
    // deleted first, so the new one starts over. With ifOpenCount, it starts only if no folder
    // was opened since, so a start begun before a sign-out never brings the download back.
    public func start(_ entry: DownloadEntry, ifOpenCount expected: Int? = nil) async throws {
        await launch()
        guard store != nil, !isIndexUnreadable else { throw DownloadEngineError.noDownloadsFolder }
        if let existing = self.entry(entry.id) {
            guard await delete(existing) else { throw DownloadEngineError.couldNotReplace }
        }
        if let expected, expected != openCount {
            throw DownloadEngineError.folderReopened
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
        halt(id, keepsLocation: true)
        entries[index].state = .paused
        save()
    }

    public func resume(_ id: String) async {
        await launch()
        guard let index = index(of: id), entries[index].state == .paused else { return }
        entries[index].state = .waiting
        failureCounts[id] = nil
        save()
        await run(id)
    }

    // Stops a download for good with a reason the tab explains.
    public func stop(_ id: String, reason: DownloadStopReason) {
        guard let index = index(of: id), entries[index].state != .downloaded else { return }
        halt(id, keepsLocation: true)
        entries[index].state = .stopped
        entries[index].stopReason = reason
        save()
    }

    // Cancels the task, removes the asset at its saved location, then the entry. Returns
    // whether the entry is gone.
    @discardableResult
    public func delete(_ entry: DownloadEntry) async -> Bool {
        await launch()
        guard let store, !isIndexUnreadable else { return false }
        halt(entry.id, keepsLocation: false)
        // The caller's copy may predate the saved asset location.
        let entry = self.entry(entry.id) ?? entry
        let snapshot = entries
        deleting.insert(entry.id)
        defer { deleting.remove(entry.id) }
        do {
            _ = try await Task.detached { try store.delete(entry, from: snapshot) }.value
            entries.removeAll { $0.id == entry.id }
            save()
            return true
        } catch {
            errorMessage = Self.deleteFailedMessage
            return false
        }
    }

    // The app came to the front with the server reachable: retry every waiting download now.
    public func retryWaiting() async {
        // Before launch has reconnected, a task from the last launch may still be running.
        await launch()
        for entry in entries where entry.isActive && tasks[entry.id] == nil {
            cancelRetry(entry.id)
            failureCounts[entry.id] = nil
            await run(entry.id)
        }
    }

    // Flipping the setting moves every running and waiting download to the other session.
    public func setAllowsCellular(_ allowed: Bool) async {
        await launch()
        guard allowed != allowsCellular else { return }
        settings.allowsCellular = allowed
        allowsCellular = allowed
        await moveToCurrentNetwork()
        await retryWaiting()
    }

    // MARK: Running tasks

    func run(_ id: String) async {
        guard let entry = entry(id), entry.isActive, tasks[id] == nil, !starting.contains(id),
              !deleting.contains(id) else { return }
        if isCancelling(id) {
            runAfterCancel.insert(id)
            return
        }
        if let expiresAt = entry.expiresAt, now() >= expiresAt {
            stop(id, reason: .expired)
            return
        }
        guard let source = source(for: entry) else {
            // Nothing on the device and no link to fetch it from.
            stop(id, reason: .removedFromDevice)
            return
        }
        guard let session = sessions[network] else { return }
        if case .remote = source, !entry.assetPath.isEmpty {
            startOver(id)
        }
        cancelRetry(id)
        let attempt = (attempts[id] ?? 0) + 1
        attempts[id] = attempt
        starting.insert(id)
        defer { starting.remove(id) }
        let network = network
        do {
            let taskID = try await session.startTask(entryID: id, title: Self.title(entry), source: source)
            let ref = TaskRef(network: network, taskID: taskID)
            guard attempts[id] == attempt, self.entry(id)?.isActive == true else {
                cancel(ref, entryID: id)
                return
            }
            guard network == self.network else {
                // The cellular setting flipped while starting: run again on the other session.
                cancel(ref, entryID: id, keepsLocation: true)
                runAfterCancel.insert(id)
                return
            }
            if tasks[id] == nil {
                adopt(ref, entryID: id, isNew: true)
            }
        } catch {
            guard attempts[id] == attempt else { return }
            // Loading a master the server no longer has fails here, before any task runs.
            fail(id, DownloadFailure(error: error) == .notFound ? .notFound : .other)
        }
    }

    func source(for entry: DownloadEntry) -> DownloadSource? {
        if let assetURL = store?.assetURL(for: entry), FileManager.default.fileExists(atPath: assetURL.path) {
            return .partial(assetURL)
        }
        return entry.sourceURL.map { .remote($0) }
    }

    // The partial asset is gone, so the new task fetches everything again.
    func startOver(_ id: String) {
        guard let index = index(of: id) else { return }
        entries[index].assetPath = ""
        entries[index].progress = 0
        entries[index].bytesDownloaded = 0
        save()
    }

    func moveToCurrentNetwork() async {
        let moving = tasks.filter { $0.value.network != network }.map(\.key)
        for id in moving {
            cancelCurrentTask(id, keepsLocation: true)
        }
        for id in moving {
            await run(id)
        }
    }

    func canAdopt(_ id: String) -> Bool {
        tasks[id] == nil && !starting.contains(id) && !deleting.contains(id) && entry(id)?.isActive == true
    }

    func adopt(_ ref: TaskRef, entryID: String, isNew: Bool) {
        tasks[entryID] = ref
        bytesBeforeTask[entryID] = isNew ? entry(entryID)?.bytesDownloaded ?? 0 : nil
    }

    func cancel(_ ref: TaskRef, entryID: String, keepsLocation: Bool = false) {
        cancelling[ref] = CancelledTask(entryID: entryID, keepsLocation: keepsLocation)
        sessions[ref.network]?.cancelTask(ref.taskID)
    }

    func cancelCurrentTask(_ id: String, keepsLocation: Bool) {
        guard let ref = tasks.removeValue(forKey: id) else { return }
        cancel(ref, entryID: id, keepsLocation: keepsLocation)
    }

    func isCancelling(_ id: String) -> Bool {
        cancelling.values.contains { $0.entryID == id }
    }

    // Ends everything in flight for an entry: its task, a pending retry and a start under way.
    func halt(_ id: String, keepsLocation: Bool) {
        attempts[id, default: 0] += 1
        if !keepsLocation {
            // A delete after a pause must also stop the earlier cancel's late location.
            for (ref, cancelled) in cancelling where cancelled.entryID == id {
                cancelling[ref]?.keepsLocation = false
            }
        }
        cancelCurrentTask(id, keepsLocation: keepsLocation)
        cancelRetry(id)
        runAfterCancel.remove(id)
        failureCounts[id] = nil
        notFoundCounts[id] = nil
    }

    func cancelRetry(_ id: String) {
        retries.removeValue(forKey: id)?()
    }

    // MARK: Helpers

    func index(of id: String) -> Int? {
        entries.firstIndex { $0.id == id }
    }

    func save() {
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
    case couldNotReplace
    case folderReopened
}
#endif
