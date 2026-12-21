// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation
import LumaVaultSDK

// One episode of a season as the series page loaded it.
public struct SavedEpisode: Codable, Equatable, Sendable {
    public var details: DownloadedEpisode
    public var available: Bool
    // Relative to the person's downloads folder. Empty when the still was missing or failed.
    public var stillPath: String

    public init(details: DownloadedEpisode, available: Bool, stillPath: String = "") {
        self.details = details
        self.available = available
        self.stillPath = stillPath
    }
}

public struct SavedSeason: Codable, Equatable, Sendable {
    public var seasonNumber: UInt32
    public var episodes: [SavedEpisode]

    public init(seasonNumber: UInt32, episodes: [SavedEpisode]) {
        self.seasonNumber = seasonNumber
        self.episodes = episodes
    }

    // stillPaths maps episode IDs to their saved stills.
    public init(from season: Lumavault_Cinema_V1_Season, stillPaths: [String: String]) {
        self.seasonNumber = season.seasonNumber
        self.episodes = season.episodes.map { episode in
            SavedEpisode(
                details: DownloadedEpisode(
                    id: episode.id,
                    seasonNumber: episode.seasonNumber,
                    episodeNumber: episode.episodeNumber,
                    title: episode.title,
                    runtimeMinutes: episode.runtimeMinutes,
                    overview: episode.overview
                ),
                available: episode.available,
                stillPath: stillPaths[episode.id] ?? ""
            )
        }
    }
}

extension DownloadEntry {
    // The series and episode details of an episode download, nil for a movie.
    public var downloadedEpisode: (series: DownloadedSeries, episode: DownloadedEpisode)? {
        guard case .episode(let series, let episode) = details.title else { return nil }
        return (series, episode)
    }
}

// The saved seasons of one person's series: one seasons-<series ID>.json per series beside the
// index, and the stills beside the posters, with the index's file protection and backup rule.
public struct SavedSeasonStore: Sendable {
    static let filePrefix = "seasons-"
    static let fileSuffix = ".json"
    static let stillPrefix = "still-"

    public let store: DownloadIndexStore

    public init(store: DownloadIndexStore) {
        self.store = store
    }

    // Nil for a series ID that is not a single safe file name.
    func fileURL(seriesID: String) -> URL? {
        guard !seriesID.isEmpty, !seriesID.contains("/"), !seriesID.hasPrefix(".") else { return nil }
        return store.folder.appending(path: Self.filePrefix + seriesID + Self.fileSuffix, directoryHint: .notDirectory)
    }

    // The saved seasons of a series, or none when nothing was saved or the file can't be read.
    public func load(seriesID: String) -> [SavedSeason] {
        guard let url = fileURL(seriesID: seriesID), let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([SavedSeason].self, from: data)) ?? []
    }

    // Replaces each given season whole and keeps the series' other saved seasons.
    public func save(_ seasons: [SavedSeason], seriesID: String) throws {
        let replaced = Set(seasons.map(\.seasonNumber))
        let kept = load(seriesID: seriesID).filter { !replaced.contains($0.seasonNumber) }
        try write(kept + seasons, seriesID: seriesID)
    }

    // Each still gets a fresh name, so a refresh never overwrites one a view is showing.
    public func saveStill(_ data: Data) throws -> String {
        let name = Self.stillPrefix + UUID().uuidString
        try store.write(data, to: store.folder.appending(path: name, directoryHint: .notDirectory))
        return name
    }

    public func stillURL(for episode: SavedEpisode) -> URL? {
        guard !episode.stillPath.isEmpty else { return nil }
        return store.folder.appending(path: episode.stillPath, directoryHint: .notDirectory)
    }

    private func write(_ seasons: [SavedSeason], seriesID: String) throws {
        guard let url = fileURL(seriesID: seriesID) else { return }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try store.write(encoder.encode(seasons), to: url)
    }

    // Whether any of these downloads belongs to the season, by the list's episode IDs or by the
    // season number the download saved.
    static func isUsed(
        seasonNumber: UInt32,
        episodeIDs: Set<String>,
        seriesID: String,
        entries: [DownloadEntry]
    ) -> Bool {
        entries.contains { entry in
            guard let (series, episode) = entry.downloadedEpisode, series.id == seriesID else { return false }
            return episodeIDs.contains(episode.id) || episode.seasonNumber == seasonNumber
        }
    }

    // The launch sweep: drops saved seasons no download uses, then every still no saved season
    // lists. Runs only on a readable index, before anything can save a season.
    public func sweep(entries: [DownloadEntry]) {
        let fileManager = FileManager.default
        let names = (try? fileManager.contentsOfDirectory(atPath: store.folder.path)) ?? []
        var keptStills = Set<String>()
        for name in names where name.hasPrefix(Self.filePrefix) && name.hasSuffix(Self.fileSuffix) {
            let seriesID = String(name.dropFirst(Self.filePrefix.count).dropLast(Self.fileSuffix.count))
            let saved = load(seriesID: seriesID)
            let used = saved.filter { season in
                Self.isUsed(
                    seasonNumber: season.seasonNumber,
                    episodeIDs: Set(season.episodes.map(\.details.id)),
                    seriesID: seriesID,
                    entries: entries
                )
            }
            if used.isEmpty {
                try? fileManager.removeItem(at: store.folder.appending(path: name, directoryHint: .notDirectory))
                continue
            }
            if used != saved {
                try? write(used, seriesID: seriesID)
            }
            keptStills.formUnion(used.flatMap(\.episodes).map(\.stillPath).filter { !$0.isEmpty })
        }
        for name in names where name.hasPrefix(Self.stillPrefix) && !keptStills.contains(name) {
            try? fileManager.removeItem(at: store.folder.appending(path: name, directoryHint: .notDirectory))
        }
    }
}

// One row of the saved season view.
public struct SavedSeasonRow: Equatable, Identifiable, Sendable {
    public var episode: DownloadedEpisode
    public var stillURL: URL?
    // Set when the episode is on this device or downloading to it.
    public var entry: DownloadEntry?
    // Where the device last stopped, from 0 to 1, only for a download it can resume.
    public var resumeFraction: Double?

    public var id: String { episode.id }
}

public struct SavedSeasonSection: Equatable, Identifiable, Sendable {
    public var seasonNumber: UInt32
    public var rows: [SavedSeasonRow]

    public var id: UInt32 { seasonNumber }

    public var title: String {
        SeriesOrdering.seasonLabel(seasonNumber)
    }
}

public enum SavedSeasonRows {
    // Every episode the saved seasons list, plus downloaded episodes a newer list dropped, from
    // their own saved details. Seasons follow the app's order, with specials last.
    public static func sections(
        seriesID: String,
        saved: [SavedSeason],
        entries: [DownloadEntry],
        savedStore: SavedSeasonStore,
        positions: LocalPositionStore
    ) -> [SavedSeasonSection] {
        let downloads = entries.filter { $0.downloadedEpisode?.series.id == seriesID }
        let byEpisodeID = Dictionary(
            downloads.compactMap { entry in entry.downloadedEpisode.map { ($0.episode.id, entry) } },
            uniquingKeysWith: { first, _ in first }
        )
        let devicePositions = positions.load()
        func row(_ episode: DownloadedEpisode, still: URL?) -> SavedSeasonRow {
            let entry = byEpisodeID[episode.id]
            return SavedSeasonRow(
                episode: episode,
                stillURL: still,
                entry: entry,
                resumeFraction: entry.flatMap { resumeFraction(devicePositions[$0.id]) }
            )
        }

        var rowsBySeason: [UInt32: [SavedSeasonRow]] = [:]
        var listed = Set<String>()
        // A save appends the seasons it replaced, so walking from the end lets the newest list win
        // when two saved seasons list the same episode.
        for season in saved.reversed() {
            for episode in season.episodes where listed.insert(episode.details.id).inserted {
                rowsBySeason[season.seasonNumber, default: []]
                    .append(row(episode.details, still: savedStore.stillURL(for: episode)))
            }
        }
        for entry in downloads {
            guard let episode = entry.downloadedEpisode?.episode, !listed.contains(episode.id) else { continue }
            rowsBySeason[episode.seasonNumber, default: []].append(row(episode, still: nil))
        }

        return rowsBySeason
            .map { seasonNumber, rows in
                SavedSeasonSection(
                    seasonNumber: seasonNumber,
                    rows: rows.sorted { $0.episode.episodeNumber < $1.episode.episodeNumber }
                )
            }
            .sorted { SeriesOrdering.seasonOrder($0.seasonNumber) < SeriesOrdering.seasonOrder($1.seasonNumber) }
    }

    // Matches LocalPositionStore.resumePosition: unwatched and finished downloads show no bar.
    static func resumeFraction(_ saved: LocalPositionStore.Saved?) -> Double? {
        guard let saved, saved.durationMs > 0, saved.positionMs > 0,
              saved.positionMs * 100 < saved.durationMs * LocalPositionStore.finishedPercent else {
            return nil
        }
        return Double(saved.positionMs) / Double(saved.durationMs)
    }
}
#endif
