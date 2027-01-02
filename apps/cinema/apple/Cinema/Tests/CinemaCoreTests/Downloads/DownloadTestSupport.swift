// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
@testable import CinemaCore
import Foundation

// Stands in for one AVAssetDownloadURLSession. Cancelled tasks report in only when a test
// calls deliverCancellations, as a real session reports them later.
@MainActor
final class FakeDownloadSession: AssetDownloadSession {
    struct Started: Equatable {
        var taskID: Int
        var entryID: String
        var source: DownloadSource
    }

    let network: DownloadNetwork
    var running: [RunningDownloadTask] = []
    var started: [Started] = []
    var cancelled: [Int] = []
    var startError: (any Error)?
    // While set, starts wait until releaseStarts, like a slow asset load.
    var holdsStarts = false
    private var heldStarts: [CheckedContinuation<Void, Never>] = []
    private var nextTaskID: Int
    private var onEvent: (@MainActor (DownloadTaskEvent) -> Void)?
    private var pendingCancellations: [RunningDownloadTask] = []

    init(network: DownloadNetwork, firstTaskID: Int = 1) {
        self.network = network
        self.nextTaskID = firstTaskID
    }

    func connect(onEvent: @escaping @MainActor (DownloadTaskEvent) -> Void) {
        self.onEvent = onEvent
    }

    func runningTasks() async -> [RunningDownloadTask] {
        running
    }

    func startTask(entryID: String, title: String, source: DownloadSource) async throws -> Int {
        if holdsStarts {
            await withCheckedContinuation { heldStarts.append($0) }
        }
        if let startError { throw startError }
        let taskID = nextTaskID
        nextTaskID += 1
        started.append(Started(taskID: taskID, entryID: entryID, source: source))
        running.append(RunningDownloadTask(taskID: taskID, entryID: entryID))
        return taskID
    }

    func cancelTask(_ taskID: Int) {
        cancelled.append(taskID)
        guard let index = running.firstIndex(where: { $0.taskID == taskID }) else { return }
        pendingCancellations.append(running.remove(at: index))
    }

    var heldStartCount: Int {
        heldStarts.count
    }

    func releaseStarts() {
        holdsStarts = false
        let held = heldStarts
        heldStarts = []
        held.forEach { $0.resume() }
    }

    func deliverCancellations() {
        let pending = pendingCancellations
        pendingCancellations = []
        for task in pending {
            onEvent?(DownloadTaskEvent(network: network, taskID: task.taskID, entryID: task.entryID, kind: .finished(.cancelled)))
        }
    }

    func send(_ taskID: Int, _ entryID: String, _ kind: DownloadTaskEvent.Kind) {
        if case .finished = kind {
            running.removeAll { $0.taskID == taskID }
        }
        onEvent?(DownloadTaskEvent(network: network, taskID: taskID, entryID: entryID, kind: kind))
    }

    var lastTaskID: Int? {
        started.last?.taskID
    }
}

// Holds retries until a test fires them.
@MainActor
final class FakeRetryScheduler {
    private(set) var delays: [Duration] = []
    private(set) var cancelledCount = 0
    private var pending: [(id: Int, fire: @MainActor @Sendable () async -> Void)] = []
    private var nextID = 0

    var scheduler: DownloadRetryScheduler {
        { [unowned self] delay, fire in
            delays.append(delay)
            nextID += 1
            let id = nextID
            pending.append((id, fire))
            return { [unowned self] in
                cancelledCount += 1
                pending.removeAll { $0.id == id }
            }
        }
    }

    var pendingCount: Int {
        pending.count
    }

    func fireAll() async {
        let due = pending
        pending = []
        for retry in due {
            await retry.fire()
        }
    }
}

@MainActor
final class DownloadEngineHarness {
    let home: URL
    let store: DownloadIndexStore
    let defaults: UserDefaults
    let suiteName: String
    let wifi: FakeDownloadSession
    let cellular: FakeDownloadSession
    let retries = FakeRetryScheduler()
    var now = Date(timeIntervalSince1970: 1_000_000)
    var keptAssets: [URL] = []
    private(set) var engine: DownloadEngine!

    static let sourceURL = URL(string: "https://api.example.test/hls/master.m3u8?exp=1")!

    init() {
        home = FileManager.default.temporaryDirectory
            .appending(path: "lumavault-engine-test-\(UUID().uuidString)", directoryHint: .isDirectory)
        store = DownloadIndexStore(userID: "user-1", homeDirectory: home)!
        suiteName = "lumavault-engine-test-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)!
        wifi = FakeDownloadSession(network: .wifiOnly, firstTaskID: 1)
        cellular = FakeDownloadSession(network: .cellular, firstTaskID: 1_001)
        engine = makeEngine()
    }

    // A new engine on the same disk, settings and sessions, as after a relaunch.
    @discardableResult
    func makeEngine() -> DownloadEngine {
        engine = DownloadEngine(
            sessions: [wifi, cellular],
            settings: DownloadSettings(defaults: defaults),
            homeDirectory: home,
            now: { [unowned self] in now },
            scheduleRetry: retries.scheduler,
            keepAsset: { [unowned self] in keptAssets.append($0) }
        )
        return engine
    }

    func cleanUp() {
        try? FileManager.default.removeItem(at: home)
        defaults.removePersistentDomain(forName: suiteName)
    }

    // Creates an asset folder where the system session would put it.
    @discardableResult
    func makeAsset(_ name: String = "movie.movpkg") throws -> URL {
        // Spelled as the index resolves saved paths, so sources compare equal.
        let url = home.appending(path: assetPath(name))
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func assetPath(_ name: String = "movie.movpkg") -> String {
        "Library/com.apple.UserManagedAssets.ABC123/\(name)"
    }

    func saved() throws -> [DownloadEntry] {
        try store.load()
    }

    static func movie(
        _ id: String = "m1",
        state: DownloadState = .waiting,
        assetPath: String = "",
        expiresAt: Date? = Date(timeIntervalSince1970: 1_000_000 + 7 * 24 * 3600)
    ) -> DownloadEntry {
        DownloadEntry(
            target: .movie(id: id),
            mediaFileID: "file-\(id)",
            quality: .p1080,
            state: state,
            sourceURL: sourceURL,
            expiresAt: expiresAt,
            assetPath: assetPath,
            details: OfflineDetails(
                title: .movie(DownloadedMovie(id: id, title: "Film \(id)", releaseYear: 2020, runtimeMinutes: 100, overview: "")),
                audioTracks: [],
                mainAudioLanguage: "",
                originalLanguage: "en"
            )
        )
    }
}
#endif
