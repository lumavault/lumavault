// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation
import Observation

@Observable
@MainActor
public final class DownloadsViewModel {
    public private(set) var entries: [DownloadEntry] = []
    public private(set) var freeBytes: Int64?
    public private(set) var errorMessage: String?
    // Set when index.json exists but can't be read, so nothing saves over it.
    public private(set) var isIndexUnreadable = false

    public let store: DownloadIndexStore
    private let freeSpace: @Sendable () -> Int64?
    private var hasLoaded = false

    public init(
        store: DownloadIndexStore,
        freeSpace: (@Sendable () -> Int64?)? = nil
    ) {
        self.store = store
        let home = store.homeDirectory
        self.freeSpace = freeSpace ?? { DownloadsViewModel.availableCapacity(at: home) }
    }

    public var totalBytes: Int64 {
        entries.reduce(0) { $0 + $1.bytesDownloaded }
    }

    public func loadIfNeeded() {
        guard !hasLoaded else { return }
        hasLoaded = true
        reload()
        #if DEBUG
        seedSampleIfRequested()
        #endif
    }

    public func reload() {
        do {
            entries = try store.load()
            errorMessage = nil
            isIndexUnreadable = false
        } catch {
            entries = []
            errorMessage = "Couldn't read your downloads."
            isIndexUnreadable = true
        }
        refreshFreeSpace()
    }

    public func refreshFreeSpace() {
        freeBytes = freeSpace()
    }

    public func delete(_ entry: DownloadEntry) {
        guard !isIndexUnreadable else { return }
        do {
            entries = try store.delete(entry, from: entries)
            errorMessage = nil
        } catch {
            errorMessage = "Couldn't delete this download."
        }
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
        guard arguments.contains(Self.seedLaunchArgument), !isIndexUnreadable else { return }
        let sample = DownloadEntry(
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
        )
        guard !entries.contains(where: { $0.id == sample.id }) else { return }
        do {
            try store.save(entries + [sample])
            entries.append(sample)
        } catch {
            errorMessage = "Couldn't add the sample download."
        }
    }
    #endif
}
#endif
