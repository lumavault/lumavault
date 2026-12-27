// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation
import Observation

// A movie on its own, or a series' episodes under one header.
public enum DownloadGroup: Equatable, Identifiable, Sendable {
    case movie(DownloadEntry)
    case series(DownloadedSeries, episodes: [DownloadEntry])

    public var id: String {
        switch self {
        case .movie(let entry): return entry.id
        case .series(let series, _): return "series:\(series.id)"
        }
    }
}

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

    // Groups keep the list's order by each group's first download; a series' episodes follow
    // the app's season and episode order, with specials last.
    public var groups: [DownloadGroup] {
        var groups: [DownloadGroup] = []
        var seriesIndex: [String: Int] = [:]
        for entry in entries {
            guard let (series, _) = entry.downloadedEpisode else {
                groups.append(.movie(entry))
                continue
            }
            if let index = seriesIndex[series.id], case .series(let first, let episodes) = groups[index] {
                groups[index] = .series(first, episodes: episodes + [entry])
            } else {
                seriesIndex[series.id] = groups.count
                groups.append(.series(series, episodes: [entry]))
            }
        }
        return groups.map { group in
            guard case .series(let series, let episodes) = group else { return group }
            return .series(series, episodes: episodes.sorted { Self.episodeOrder($0) < Self.episodeOrder($1) })
        }
    }

    // The series poster saved with any of its downloads.
    public func posterURL(for episodes: [DownloadEntry]) -> URL? {
        episodes.lazy.compactMap { self.store.posterURL(for: $0) }.first
    }

    // The saved season view's rows, read from the saved seasons and the device's positions.
    public func savedSeasonSections(seriesID: String) -> [SavedSeasonSection] {
        let saved = SavedSeasonStore(store: store)
        return SavedSeasonRows.sections(
            seriesID: seriesID,
            saved: saved.load(seriesID: seriesID),
            entries: entries,
            savedStore: saved,
            positions: LocalPositionStore(store: store)
        )
    }

    private static func episodeOrder(_ entry: DownloadEntry) -> (UInt32, UInt32) {
        guard let episode = entry.downloadedEpisode?.episode else { return (0, 0) }
        return (SeriesOrdering.seasonOrder(episode.seasonNumber), episode.episodeNumber)
    }

    // Saved art is not counted: only the downloads themselves.
    public var totalBytes: Int64 {
        entries.reduce(0) { $0 + $1.bytesDownloaded }
    }

    public func loadIfNeeded() async {
        refreshFreeSpace()
        guard !hasLoaded else { return }
        hasLoaded = true
        await engine.activate(store)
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
}

extension CardMenuSubject {
    // A row on the Downloads tab. Its title's page is offered only online.
    public static func download(_ entry: DownloadEntry, isOnline: Bool) -> CardMenuSubject {
        let route: CinemaDetailRoute
        switch entry.details.title {
        case .movie(let movie):
            route = .movie(id: movie.id)
        case .episode(let series, _):
            route = .series(id: series.id)
        }
        return .download(
            target: entry.target,
            route: isOnline ? route : nil,
            isPlayable: entry.state == .downloaded,
            isOnDevice: true
        )
    }

    // A saved season's episode. entry is nil when it was never downloaded.
    public static func savedEpisode(
        id: String,
        seriesID: String,
        entry: DownloadEntry?,
        isOnline: Bool
    ) -> CardMenuSubject {
        .download(
            target: .episode(id: id),
            route: isOnline ? .series(id: seriesID) : nil,
            isPlayable: entry?.state == .downloaded,
            isOnDevice: entry != nil
        )
    }
}
#endif
