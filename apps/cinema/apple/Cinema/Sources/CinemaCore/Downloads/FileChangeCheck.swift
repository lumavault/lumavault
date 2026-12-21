// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation

// Stops a running or paused download whose stored file the server replaced or removed, so it
// never finishes as a mix of two files. Finished downloads are never checked.
@MainActor
public final class FileChangeCheck {
    let engine: DownloadEngine
    let store: DownloadIndexStore
    // GetPlaybackFile: the stored file the target plays now, empty when none is stored.
    let playbackFile: @Sendable (PlaybackTarget) async throws -> String
    private var checking: Set<String> = []
    // The last check a missing object started, so tests can wait for it.
    private(set) var lastCheck: Task<Void, Never>?

    public init(
        engine: DownloadEngine,
        store: DownloadIndexStore,
        playbackFile: @escaping @Sendable (PlaybackTarget) async throws -> String
    ) {
        self.engine = engine
        self.store = store
        self.playbackFile = playbackFile
    }

    // Confirms each missing object as the engine reports it.
    public func attach() {
        engine.onMissingObject = { [weak self] id in
            guard let self else { return }
            self.lastCheck = Task { await self.check(id) }
        }
    }

    // The app came to the front with the server reachable.
    public func checkAll() async {
        // With two folders at launch the engine opened neither; this person's is the one left.
        await engine.activate(store)
        for entry in engine.entries where Self.isChecked(entry) {
            await check(entry.id)
        }
    }

    func check(_ id: String) async {
        guard engine.store?.folder == store.folder, let entry = engine.entry(id), Self.isChecked(entry),
              !checking.contains(id) else { return }
        checking.insert(id)
        defer { checking.remove(id) }
        let openCount = engine.openCount
        // A failed call is a passing failure: the next check tries again.
        guard let fileID = try? await playbackFile(entry.target) else { return }
        // A pause, delete, Download again or sign-out may have happened meanwhile.
        guard engine.openCount == openCount, let current = engine.entry(id), Self.isChecked(current),
              current.mediaFileID == entry.mediaFileID else { return }
        // A missing object counts only within the download's 7 days.
        let isMissing = engine.isMissingObject(id) && (current.expiresAt.map { engine.now() < $0 } ?? true)
        if let reason = Self.stopReason(mediaFileID: current.mediaFileID, playbackFileID: fileID, isMissing: isMissing) {
            engine.stop(id, reason: reason)
        }
    }

    // No stored file means the title left the library. A different file, or a missing object
    // under the same file, as after a conversion swap or a manual match, means it was updated.
    static func stopReason(mediaFileID: String, playbackFileID: String, isMissing: Bool) -> DownloadStopReason? {
        if playbackFileID.isEmpty {
            return .missingObject
        }
        if playbackFileID != mediaFileID || isMissing {
            return .fileChanged
        }
        return nil
    }

    static func isChecked(_ entry: DownloadEntry) -> Bool {
        entry.isActive || entry.state == .paused
    }
}
#endif
