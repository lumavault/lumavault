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

    // Sign out and Switch server, before the token is cleared. The person may be offline and
    // unknown, so every folder goes: only one person's folder exists at a time.
    public func signOut() async {
        await enqueue {
            self.readyUserID = nil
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
            for id in active {
                self.engine.pause(id)
            }
            let earlier = Self.loadPausedBySignIn(in: store)
            Self.savePausedBySignIn(Array(Set(earlier + active)).sorted(), in: store)
        }
    }

    // The app reached the server and confirmed who is signed in. Anyone else's downloads go
    // before the app opens, so a deleted account's go at the next sign-in. Lost Cinema access
    // deletes the person's own. Otherwise the downloads a rejected session paused resume.
    public func reachedServer(userID: String, canWatch: Bool) async {
        await enqueue {
            for other in DownloadIndexStore.userIDs(homeDirectory: self.homeDirectory) where other != userID {
                await self.deleteDownloads(userID: other)
            }
            if canWatch {
                await self.resumePausedBySignIn(userID: userID)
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
        if engine.store?.folder == store.folder, !engine.isIndexUnreadable {
            for entry in engine.entries {
                await engine.delete(entry)
            }
        } else {
            // The engine runs no task for a folder it hasn't opened: launch and activate cancel
            // them. An index that can't be read leaves its assets to the next launch's sweep.
            for entry in (try? store.load()) ?? [] {
                if let assetURL = store.assetURL(for: entry) {
                    try? FileManager.default.removeItem(at: assetURL)
                }
            }
        }
        try? FileManager.default.removeItem(at: store.folder)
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
