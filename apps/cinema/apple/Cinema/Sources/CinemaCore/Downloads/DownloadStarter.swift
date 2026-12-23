// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Observation

// Starts a download from a movie page or an episode row: asks the server for a 7-day master,
// saves the poster beside the index, and hands the entry to the engine. An episode started from
// the series page also saves its season's details afterwards.
@Observable
@MainActor
public final class DownloadStarter {
    public static let refusedMessage = "Can't download to this device yet."
    static let failedMessage = "Couldn't start this download."

    // Targets whose StartDownload call is under way.
    public private(set) var startingIDs: Set<String> = []

    @ObservationIgnored public let engine: DownloadEngine
    @ObservationIgnored public let store: DownloadIndexStore
    @ObservationIgnored private let client: any CinemaLibraryClient
    @ObservationIgnored private let capabilities: @MainActor () -> Lumavault_Cinema_V1_PlaybackCapabilities
    @ObservationIgnored private let loadArt: @Sendable (String) async -> Data?
    // The latest season save. Each waits for the one before, so an older list never lands last.
    @ObservationIgnored private(set) var seasonSave: Task<Void, Never>?

    public init(
        client: any CinemaLibraryClient,
        engine: DownloadEngine,
        store: DownloadIndexStore,
        capabilities: @escaping @MainActor () -> Lumavault_Cinema_V1_PlaybackCapabilities = {
            DownloadStarter.bestQualityCapabilities()
        },
        loadArt: @escaping @Sendable (String) async -> Data? = { url in
            await SignedArtLoader.shared.loadData(for: url)
        }
    ) {
        self.client = client
        self.engine = engine
        self.store = store
        self.capabilities = capabilities
        self.loadArt = loadArt
    }

    // A download asks for the best quality, not the streaming one, until the viewer can choose
    // one for downloads (LUM-522).
    public static func bestQualityCapabilities() -> Lumavault_Cinema_V1_PlaybackCapabilities {
        var capabilities = ApplePlaybackCapabilities.current()
        capabilities.maxQuality = .qualityTier4K
        return capabilities
    }

    // Opens the person's downloads in the engine, so pages show each title's state.
    public func activate() async {
        await engine.activate(store)
    }

    public func entry(for target: PlaybackTarget) -> DownloadEntry? {
        guard isOpen else { return nil }
        return engine.entry(target.id)
    }

    // Set when the person's index exists but can't be read, so nothing can be added to it.
    public var isIndexUnreadable: Bool {
        isOpen && engine.isIndexUnreadable
    }

    private var isOpen: Bool {
        engine.store?.folder == store.folder
    }

    public func isStarting(_ target: PlaybackTarget) -> Bool {
        startingIDs.contains(target.id)
    }

    // Returns a message to show when the download could not start. season is the episode's
    // season as the series page loaded it; Download again from the Downloads tab has none and
    // keeps the saved one.
    public func start(_ target: PlaybackTarget, season: Lumavault_Cinema_V1_Season? = nil) async -> String? {
        guard !startingIDs.contains(target.id) else { return nil }
        startingIDs.insert(target.id)
        defer { startingIDs.remove(target.id) }

        await activate()
        guard isOpen, !engine.isIndexUnreadable else { return Self.failedMessage }
        // A sign-out, a person switch or lost access while this start waits deletes the
        // folder and reopens it; the start must not bring the download back.
        let openCount = engine.openCount
        var isCurrent: Bool { engine.openCount == openCount }
        guard !isListed(target) else { return nil }

        let response: Lumavault_Cinema_V1_StartDownloadResponse
        do {
            response = try await client.startDownload(target: target, capabilities: capabilities())
        } catch let error as ConnectError where error.code == .failedPrecondition {
            return Self.refusedMessage
        } catch {
            return UserFacingError.message(for: error, fallback: Self.failedMessage)
        }
        guard response.hasMaster, let sourceURL = URL(string: response.master.url),
              let details = Self.details(from: response, target: target) else {
            return Self.failedMessage
        }

        let posterURL = response.hasMovie ? response.movie.posterURL : response.series.posterURL
        let posterData = posterURL.isEmpty ? nil : await loadArt(posterURL)
        // Another page may have started this title meanwhile.
        guard isCurrent, !isListed(target) else { return nil }
        let posterPath = posterData.flatMap { try? store.savePoster($0) } ?? ""
        let entry = DownloadEntry(
            target: target,
            mediaFileID: response.mediaFileID,
            state: .waiting,
            sourceURL: sourceURL,
            expiresAt: response.master.hasExpiresAt ? response.master.expiresAt.date : nil,
            posterPath: posterPath,
            details: details
        )
        do {
            try await engine.start(entry, ifOpenCount: openCount)
            if let season, response.hasSeries {
                saveSeasons([season], seriesID: response.series.id, openCount: openCount)
            }
            return nil
        } catch {
            if let posterURL = store.posterURL(for: entry) {
                try? FileManager.default.removeItem(at: posterURL)
            }
            return isCurrent ? Self.failedMessage : nil
        }
    }

    // The series page loaded online: saves again each of its seasons that has a download.
    public func refreshSeasons(_ seasons: [Lumavault_Cinema_V1_Season], seriesID: String) {
        saveSeasons(seasons, seriesID: seriesID, openCount: nil)
    }

    // Saves in the background, after the download is handed to the engine, so stills never
    // delay or fail a start. A start passes the open count it started under, so a sign-out
    // while an earlier save runs drops this one; a refresh reads it after opening the folder
    // and keeps only seasons that have a download.
    private func saveSeasons(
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

    public func pause(_ target: PlaybackTarget) {
        engine.pause(target.id)
    }

    public func resume(_ target: PlaybackTarget) async {
        await engine.resume(target.id)
    }

    // Returns a message to show when the download could not be deleted.
    public func delete(_ target: PlaybackTarget) async -> String? {
        guard let entry = entry(for: target) else { return nil }
        guard await engine.delete(entry) else {
            return engine.errorMessage ?? DownloadEngine.deleteFailedMessage
        }
        return nil
    }

    // Listed and not stopped: a stopped download is what Download again replaces.
    private func isListed(_ target: PlaybackTarget) -> Bool {
        guard let entry = entry(for: target) else { return false }
        return entry.state != .stopped
    }

    static func details(
        from response: Lumavault_Cinema_V1_StartDownloadResponse,
        target: PlaybackTarget
    ) -> OfflineDetails? {
        let title: DownloadedTitle
        switch target {
        case .movie:
            guard response.hasMovie else { return nil }
            let movie = response.movie
            title = .movie(DownloadedMovie(
                id: movie.id,
                title: movie.title,
                releaseYear: movie.releaseYear,
                runtimeMinutes: movie.runtimeMinutes,
                overview: movie.overview
            ))
        case .episode:
            guard response.hasSeries, response.hasEpisode else { return nil }
            let episode = response.episode
            title = .episode(
                series: DownloadedSeries(id: response.series.id, title: response.series.title),
                episode: DownloadedEpisode(
                    id: episode.id,
                    seasonNumber: episode.seasonNumber,
                    episodeNumber: episode.episodeNumber,
                    title: episode.title,
                    runtimeMinutes: episode.runtimeMinutes,
                    overview: episode.overview
                )
            )
        }
        return OfflineDetails(
            title: title,
            audioTracks: response.audioTracks.map {
                DownloadedAudioTrack(
                    id: $0.id,
                    language: $0.language,
                    label: $0.label,
                    codec: $0.codec,
                    channels: $0.channels,
                    isDefault: $0.isDefault
                )
            },
            originalLanguage: response.originalLanguage
        )
    }
}
#endif
