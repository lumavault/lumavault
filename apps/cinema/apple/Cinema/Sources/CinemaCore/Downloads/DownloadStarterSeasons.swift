#if !os(tvOS)
import Foundation
import LumaVaultSDK

// Saves the season details an episode's download shows offline.
extension DownloadStarter {
    // The series page loaded online: saves again each of its seasons that has a download.
    public func refreshSeasons(_ seasons: [Lumavault_Cinema_V1_Season], seriesID: String) {
        saveSeasons(seasons, seriesID: seriesID, openCount: nil)
    }

    // Saves in the background, after the download is handed to the engine, so stills never
    // delay or fail a start. A start passes the open count it started under, so a sign-out
    // while an earlier save runs drops this one; a refresh reads it after opening the folder
    // and keeps only seasons that have a download.
    func saveSeasons(
        _ seasons: [Lumavault_Cinema_V1_Season],
        seriesID: String,
        openCount: Int?
    ) {
        let previous = seasonSave
        seasonSave = Task { [weak self] in
            await previous?.value
            await self?.performSeasonSave(seasons, seriesID: seriesID, startedOpenCount: openCount)
        }
    }

    private func performSeasonSave(
        _ seasons: [Lumavault_Cinema_V1_Season],
        seriesID: String,
        startedOpenCount: Int?
    ) async {
        let onlyWithDownloads = startedOpenCount == nil
        if onlyWithDownloads {
            await activate()
        }
        guard isOpen, !engine.isIndexUnreadable else { return }
        let openCount = engine.openCount
        if let startedOpenCount, startedOpenCount != openCount { return }
        let entries = engine.entries
        let seasons = !onlyWithDownloads ? seasons : seasons.filter { season in
            SavedSeasonStore.isUsed(
                seasonNumber: season.seasonNumber,
                episodeIDs: Set(season.episodes.map(\.id)),
                seriesID: seriesID,
                entries: entries
            )
        }
        guard !seasons.isEmpty else { return }

        let saved = SavedSeasonStore(store: store)
        let loadArt = loadArt
        var stillPaths: [String: String] = [:]
        await withTaskGroup(of: (String, Data?).self) { group in
            for episode in seasons.flatMap(\.episodes) where !episode.stillURL.isEmpty {
                let url = episode.stillURL
                group.addTask { (episode.id, await loadArt(url)) }
            }
            for await (episodeID, data) in group {
                // A sign-out meanwhile deleted the folder, and a write would make it again.
                guard let data, engine.openCount == openCount else { continue }
                if let path = try? saved.saveStill(data) {
                    stillPaths[episodeID] = path
                }
            }
        }
        guard isOpen, engine.openCount == openCount else { return }
        try? saved.save(seasons.map { SavedSeason(from: $0, stillPaths: stillPaths) }, seriesID: seriesID)
    }
}
#endif
