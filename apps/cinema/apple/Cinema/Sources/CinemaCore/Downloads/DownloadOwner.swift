// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation
import Observation

// Keeps downloads tied to the person they belong to. Sign out, Switch server, a different
// person signing in and lost Cinema access all delete through deleteDownloads. A rejected
// session only pauses them, and the same person signing in resumes them.
@Observable
@MainActor
public final class DownloadOwner {
    // The IDs a rejected session paused, kept in the person's folder until they sign in again.
    static let pausedBySignInFileName = "paused-until-sign-in.json"

    // The person whose downloads are settled for this launch: no one else's are on the device.
    public private(set) var readyUserID: String?

    @ObservationIgnored let engine: DownloadEngine
    @ObservationIgnored let homeDirectory: URL
    // The last queued change, so a pause, a resume and a delete never interleave.
    @ObservationIgnored private var queue: Task<Void, Never>?

    public init(
        engine: DownloadEngine,
        homeDirectory: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
    ) {
        self.engine = engine
        self.homeDirectory = homeDirectory
    }

    public func isReady(for userID: String) -> Bool {
        readyUserID == userID
    }

    // Sign out and Switch server, before the token is cleared. Queued progress gets a short try
    // first. The person may be offline and unknown, so every folder goes: only one person's
    // folder exists at a time. With no one signed in, as on the sign-in screen after a rejected
    // session, the kept downloads stay for the next sign-in to settle.
    public func signOut(isSignedIn: Bool, client: (any CinemaLibraryClient)?) async {
        guard isSignedIn else { return }
        await enqueue {
            // Only the confirmed person's queue, so no one's progress lands on another account.
            if let userID = self.readyUserID {
                await self.sendQueuedProgress(userID: userID, client: client)
            }
            self.readyUserID = nil
            // A first download still waiting on the server has no folder for the loop below.
            self.engine.openCount += 1
            for userID in DownloadIndexStore.userIDs(homeDirectory: self.homeDirectory) {
                await self.deleteDownloads(userID: userID)
            }
        }
    }

    // The server rejected the session. Running and waiting downloads pause and stay on the
    // device, hidden behind the sign-in screen, until someone signs in.
    public func sessionRejected() async {
        await enqueue {
            await self.engine.launch()
            guard let store = self.engine.store, !self.engine.isIndexUnreadable else { return }
            let active = self.engine.entries.filter(\.isActive).map(\.id)
            guard !active.isEmpty else { return }
            // Recorded first, so an app killed midway still resumes them at the next sign-in.
            let earlier = Self.loadPausedBySignIn(in: store)
            Self.savePausedBySignIn(Array(Set(earlier + active)).sorted(), in: store)
            for id in active {
                self.engine.pause(id)
            }
        }
    }

    // The app reached the server and confirmed who is signed in. Anyone else's downloads go
    // before the app opens, so a deleted account's go at the next sign-in. Lost Cinema access
    // deletes the person's own. Otherwise the downloads a rejected session paused resume, and
    // progress watched offline is sent before the app opens, so Home already shows it.
    public func reachedServer(userID: String, canWatch: Bool, client: (any CinemaLibraryClient)?) async {
        await enqueue {
            for other in DownloadIndexStore.userIDs(homeDirectory: self.homeDirectory) where other != userID {
                await self.deleteDownloads(userID: other)
            }
            if canWatch {
                await self.resumePausedBySignIn(userID: userID)
                await self.sendQueuedProgress(userID: userID, client: client)
            } else {
                await self.deleteDownloads(userID: userID)
            }
            self.readyUserID = userID
        }
    }

    // The one delete routine: cancel the person's tasks, delete their assets at the saved
    // locations, then delete their folder.
    func deleteDownloads(userID: String) async {
        guard let store = DownloadIndexStore(userID: userID, homeDirectory: homeDirectory) else { return }
        await engine.launch()
        let isOpen = engine.store?.folder == store.folder
        if isOpen {
            // Marks a download start still waiting on the server as stale before any await.
            engine.openCount += 1
        }
        if isOpen, !engine.isIndexUnreadable {
            for entry in engine.entries {
                await engine.delete(entry)
            }
        } else {
            // The engine runs no task for a folder it hasn't opened: launch and activate cancel
            // them. An index that can't be read leaves its assets to the sweep below.
            for entry in (try? store.load()) ?? [] {
                if let assetURL = store.assetURL(for: entry) {
                    try? FileManager.default.removeItem(at: assetURL)
                }
            }
        }
        try? FileManager.default.removeItem(at: store.folder)
        if isOpen {
            // Drops entries a failed delete left in memory, so nothing saves them back.
            engine.open(store)
        }
        await sweepUnlistedAssets()
    }

    // Assets no remaining index lists: ones a failed delete or an unreadable index left behind.
    // Only the person signing in can have a folder left, and their downloads can't start
    // until this step is done, so no task is writing an asset the sweep doesn't know.
    private func sweepUnlistedAssets() async {
        let home = homeDirectory
        let userIDs = DownloadIndexStore.userIDs(homeDirectory: home)
        guard let listed = DownloadIndexStore.listedAssetPaths(homeDirectory: home, userIDs: userIDs) else { return }
        await Task.detached { _ = DownloadIndexStore.sweepUnlistedAssets(homeDirectory: home, listed: listed) }.value
    }

    // Limited to the offline launch timeout, so a server that drops out again never holds up
    // opening the app or signing out. What is not sent stays queued.
    private func sendQueuedProgress(userID: String, client: (any CinemaLibraryClient)?) async {
        guard let client, let store = DownloadIndexStore(userID: userID, homeDirectory: homeDirectory) else { return }
        _ = await ProgressQueue(store: store).send(client: client, within: OfflineGate.viewerTimeout)
    }

    private func resumePausedBySignIn(userID: String) async {
        guard let store = DownloadIndexStore(userID: userID, homeDirectory: homeDirectory) else { return }
        let ids = Self.loadPausedBySignIn(in: store)
        guard !ids.isEmpty else { return }
        await engine.activate(store)
        for id in ids {
            await engine.resume(id)
        }
        try? FileManager.default.removeItem(at: Self.pausedBySignInURL(in: store))
    }

    private func enqueue(_ work: @escaping @MainActor () async -> Void) async {
        let previous = queue
        let next = Task { @MainActor in
            await previous?.value
            await work()
        }
        queue = next
        await next.value
    }

    static func pausedBySignInURL(in store: DownloadIndexStore) -> URL {
        store.folder.appending(path: pausedBySignInFileName, directoryHint: .notDirectory)
    }

    static func loadPausedBySignIn(in store: DownloadIndexStore) -> [String] {
        guard let data = try? Data(contentsOf: pausedBySignInURL(in: store)) else { return [] }
        return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }

    // Same protection as the index, which lives beside it and already keeps the folder out
    // of backups.
    static func savePausedBySignIn(_ ids: [String], in store: DownloadIndexStore) {
        guard let data = try? JSONEncoder().encode(ids) else { return }
        try? data.write(
            to: pausedBySignInURL(in: store),
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
    }
}
#endif
