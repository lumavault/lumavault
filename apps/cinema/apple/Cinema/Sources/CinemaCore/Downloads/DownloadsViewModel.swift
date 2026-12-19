// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation
import Observation

@Observable
@MainActor
public final class DownloadsViewModel {
    public private(set) var freeBytes: Int64?

    public let store: DownloadIndexStore
    public let engine: DownloadEngine
    private let freeSpace: @Sendable () -> Int64?
    private var hasLoaded = false
    private var isDeleting = false

    public init(
        engine: DownloadEngine,
        store: DownloadIndexStore,
        freeSpace: (@Sendable () -> Int64?)? = nil
    ) {
        self.engine = engine
        self.store = store
        let home = store.homeDirectory
        self.freeSpace = freeSpace ?? { DownloadsViewModel.availableCapacity(at: home) }
    }

    // The engine's list, once it holds this person's downloads.
    private var isOpen: Bool {
        engine.store?.folder == store.folder
    }

    public var entries: [DownloadEntry] {
        isOpen ? engine.entries : []
    }

    public var errorMessage: String? {
        isOpen ? engine.errorMessage : nil
    }

    // Set when index.json exists but can't be read, so nothing saves over it.
    public var isIndexUnreadable: Bool {
        isOpen && engine.isIndexUnreadable
    }

    public var totalBytes: Int64 {
        entries.reduce(0) { $0 + $1.bytesDownloaded }
    }

    public func loadIfNeeded() async {
        refreshFreeSpace()
        guard !hasLoaded else { return }
        hasLoaded = true
        await engine.activate(store)
        #if DEBUG
        seedSampleIfRequested()
        #endif
    }

    public func refreshFreeSpace() {
        freeBytes = freeSpace()
    }

    public func pause(_ entry: DownloadEntry) {
        engine.pause(entry.id)
    }

    public func resume(_ entry: DownloadEntry) async {
        await engine.resume(entry.id)
    }

    // One delete runs at a time so a second one never saves a list that still holds the first.
    public func delete(_ entry: DownloadEntry) async {
        guard isOpen, !isDeleting else { return }
        isDeleting = true
        defer { isDeleting = false }
        await engine.delete(entry)
        refreshFreeSpace()
    }

    // Free space as the system reports it for files the person asked for.
    nonisolated static func availableCapacity(at url: URL) -> Int64? {
        let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return values?.volumeAvailableCapacityForImportantUsage
    }

    #if DEBUG
    // Launch argument that adds a sample entry so the tab can be checked before real
    // downloads exist. LUM-516 removes it.
    public static let seedLaunchArgument = "-SeedSampleDownload"

    public func seedSampleIfRequested(arguments: [String] = ProcessInfo.processInfo.arguments) {
        guard arguments.contains(Self.seedLaunchArgument), isOpen else { return }
        engine.seed(DownloadEntry(
            target: .movie(id: "sample-movie"),
            mediaFileID: "sample-media-file",
            state: .downloading,
            progress: 0.42,
            bytesDownloaded: 1_850_000_000,
            details: OfflineDetails(
                title: .movie(DownloadedMovie(
                    id: "sample-movie",
                    title: "Sample Movie",
                    releaseYear: 2024,
                    runtimeMinutes: 118,
                    overview: "A sample download for checking the Downloads tab."
                )),
                audioTracks: [
                    DownloadedAudioTrack(
                        id: "audio-1",
                        language: "en",
                        label: "English",
                        codec: "eac3",
                        channels: 6,
                        isDefault: true
                    ),
                ],
                originalLanguage: "en"
            )
        ))
    }
    #endif
}
#endif
