// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
@testable import CinemaCore
import Foundation
import LumaVaultSDK
import Testing

@MainActor
@Suite
struct SavedSeasonTests {
    nonisolated static let stillBytes = Data("still".utf8)
    nonisolated static let failingStill = "https://gw.example.test/still/broken?ticket=t"

    static func episode(
        _ id: String,
        season: UInt32 = 1,
        number: UInt32,
        still: String? = nil
    ) -> Lumavault_Cinema_V1_Episode {
        var episode = Lumavault_Cinema_V1_Episode()
        episode.id = id
        episode.seasonNumber = season
        episode.episodeNumber = number
        episode.title = "Episode \(id)"
        episode.overview = "About \(id)."
        episode.runtimeMinutes = 50
        episode.stillURL = still ?? "https://gw.example.test/still/\(id)?ticket=t"
        episode.available = true
        return episode
    }

    static func season(_ number: UInt32, _ episodes: [Lumavault_Cinema_V1_Episode]) -> Lumavault_Cinema_V1_Season {
        var season = Lumavault_Cinema_V1_Season()
        season.seasonNumber = number
        season.episodes = episodes
        return season
    }

    static func seriesResponse(_ seasons: [Lumavault_Cinema_V1_Season]) -> Lumavault_Cinema_V1_GetSeriesResponse {
        var response = Lumavault_Cinema_V1_GetSeriesResponse()
        response.series.id = "s1"
        response.series.title = "Severance"
        response.series.seasons = seasons
        return response
    }

    static func downloadResponse(_ episode: Lumavault_Cinema_V1_Episode) -> Lumavault_Cinema_V1_StartDownloadResponse {
        var response = DownloadStarterTests.movieResponse()
        response.clearMovie()
        response.series.id = "s1"
        response.series.title = "Severance"
        response.series.posterURL = "https://gw.example.test/poster/s1?ticket=t"
        response.episode = episode
        return response
    }

    static func starter(_ h: DownloadEngineHarness, client: FakeDetailsCinemaClient) -> DownloadStarter {
        DownloadStarter(
            client: client,
            engine: h.engine,
            store: h.store,
            capabilities: { Lumavault_Cinema_V1_PlaybackCapabilities() },
            loadArt: { url in url == failingStill ? nil : stillBytes }
        )
    }

    static func episodeEntry(_ id: String, season: UInt32, number: UInt32, state: DownloadState) -> DownloadEntry {
        DownloadEntry(
            target: .episode(id: id),
            mediaFileID: "file-\(id)",
            quality: .p1080,
            state: state,
            details: OfflineDetails(
                title: .episode(
                    series: DownloadedSeries(id: "s1", title: "Severance"),
                    episode: DownloadedEpisode(
                        id: id,
                        seasonNumber: season,
                        episodeNumber: number,
                        title: "Episode \(id)",
                        runtimeMinutes: 50,
                        overview: ""
                    )
                ),
                audioTracks: [],
                mainAudioLanguage: "",
                originalLanguage: "en"
            )
        )
    }

    @Test func startingAnEpisodeFromTheSeriesPageSavesItsSeason() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let e1 = Self.episode("e1", number: 1)
        let e2 = Self.episode("e2", number: 2)
        let client = FakeDetailsCinemaClient(
            seriesResponse: .success(Self.seriesResponse([Self.season(1, [e1, e2]), Self.season(2, [Self.episode("e3", season: 2, number: 1)])])),
            downloadResponse: .success(Self.downloadResponse(e2))
        )
        let starter = Self.starter(h, client: client)
        let viewModel = SeriesDetailViewModel(seriesID: "s1", client: client, downloads: starter)
        await viewModel.loadIfNeeded()
        // Nothing is downloaded yet, so the load saves nothing.
        await starter.seasonSave?.value
        #expect(SavedSeasonStore(store: h.store).load(seriesID: "s1").isEmpty)

        await viewModel.startDownload(e2)
        await starter.seasonSave?.value

        #expect(viewModel.actionError == nil)
        let saved = SavedSeasonStore(store: h.store).load(seriesID: "s1")
        #expect(saved.map(\.seasonNumber) == [1])
        #expect(saved[0].episodes.map(\.details.id) == ["e1", "e2"])
        #expect(saved[0].episodes[0].details == DownloadedEpisode(
            id: "e1", seasonNumber: 1, episodeNumber: 1, title: "Episode e1", runtimeMinutes: 50, overview: "About e1."
        ))
        #expect(saved[0].episodes[0].available)
        let stillURL = try #require(SavedSeasonStore(store: h.store).stillURL(for: saved[0].episodes[0]))
        #expect(try Data(contentsOf: stillURL) == Self.stillBytes)
    }

    @Test func aSeriesPageLoadRefreshesASeasonWithADownload() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let e1 = Self.episode("e1", number: 1)
        let client = FakeDetailsCinemaClient(
            seriesResponse: .success(Self.seriesResponse([Self.season(1, [e1])])),
            downloadResponse: .success(Self.downloadResponse(e1))
        )
        let starter = Self.starter(h, client: client)
        #expect(await starter.start(.episode(id: "e1"), season: Self.season(1, [e1])) == nil)
        await starter.seasonSave?.value

        // The series page now lists a new episode and a season with no download.
        let newer = FakeDetailsCinemaClient(
            seriesResponse: .success(Self.seriesResponse([
                Self.season(1, [e1, Self.episode("e2", number: 2)]),
                Self.season(2, [Self.episode("e3", season: 2, number: 1)]),
            ]))
        )
        let viewModel = SeriesDetailViewModel(seriesID: "s1", client: newer, downloads: starter)
        await viewModel.loadIfNeeded()
        await starter.seasonSave?.value

        let saved = SavedSeasonStore(store: h.store).load(seriesID: "s1")
        #expect(saved.map(\.seasonNumber) == [1])
        #expect(saved[0].episodes.map(\.details.id) == ["e1", "e2"])
    }

    @Test func downloadAgainKeepsTheSavedSeason() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let e1 = Self.episode("e1", number: 1)
        let client = FakeDetailsCinemaClient(downloadResponse: .success(Self.downloadResponse(e1)))
        let starter = Self.starter(h, client: client)
        #expect(await starter.start(.episode(id: "e1"), season: Self.season(1, [e1, Self.episode("e2", number: 2)])) == nil)
        await starter.seasonSave?.value
        let store = SavedSeasonStore(store: h.store)
        let before = store.load(seriesID: "s1")
        h.engine.stop("episode:e1", reason: .expired)
        h.wifi.deliverCancellations()

        // The Downloads tab has no loaded season.
        #expect(await starter.start(.episode(id: "e1")) == nil)
        await starter.seasonSave?.value

        #expect(store.load(seriesID: "s1") == before)
        #expect(before.first?.episodes.count == 2)
    }

    @Test func aFailedStillSavesAsNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let e1 = Self.episode("e1", number: 1, still: Self.failingStill)
        let e2 = Self.episode("e2", number: 2, still: "")
        let client = FakeDetailsCinemaClient(downloadResponse: .success(Self.downloadResponse(e1)))
        let starter = Self.starter(h, client: client)

        #expect(await starter.start(.episode(id: "e1"), season: Self.season(1, [e1, e2])) == nil)
        await starter.seasonSave?.value

        let saved = SavedSeasonStore(store: h.store).load(seriesID: "s1")
        #expect(saved.first?.episodes.map(\.stillPath) == ["", ""])
        #expect(h.engine.entry("episode:e1") != nil)
    }

    @Test func aDownloadedEpisodeMissingFromANewerListStillShows() throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let store = SavedSeasonStore(store: h.store)
        let newer = SavedSeason(from: Self.season(1, [Self.episode("e1", number: 1), Self.episode("e3", number: 3)]), stillPaths: [:])
        let specials = SavedSeason(from: Self.season(0, [Self.episode("x1", season: 0, number: 1)]), stillPaths: [:])
        try store.save([specials, newer], seriesID: "s1")
        let entries = [
            Self.episodeEntry("e2", season: 1, number: 2, state: .downloaded),
            Self.episodeEntry("e3", season: 1, number: 3, state: .downloading),
            Self.episodeEntry("x1", season: 0, number: 1, state: .downloaded),
        ]
        LocalPositionStore(store: h.store).save(
            target: .episode(id: "e2"), positionMs: 600_000, durationMs: 3_000_000, listed: nil
        )

        let sections = SavedSeasonRows.sections(
            seriesID: "s1",
            saved: store.load(seriesID: "s1"),
            entries: entries,
            savedStore: store,
            positions: LocalPositionStore(store: h.store)
        )

        // Specials come last, and e2 shows from its own details.
        #expect(sections.map(\.title) == ["Season 1", "Specials"])
        #expect(sections[0].rows.map(\.id) == ["e1", "e2", "e3"])
        #expect(sections[0].rows[0].entry == nil)
        #expect(sections[0].rows[1].entry?.state == .downloaded)
        #expect(sections[0].rows[1].resumeFraction == 0.2)
        #expect(sections[0].rows[2].entry?.state == .downloading)
        #expect(sections[0].rows[2].resumeFraction == nil)
    }

    @Test func withoutASavedSeasonOnlyDownloadsShow() throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let sections = SavedSeasonRows.sections(
            seriesID: "s1",
            saved: [],
            entries: [Self.episodeEntry("e2", season: 1, number: 2, state: .downloaded), DownloadEngineHarness.movie()],
            savedStore: SavedSeasonStore(store: h.store),
            positions: LocalPositionStore(store: h.store)
        )
        #expect(sections.map(\.seasonNumber) == [1])
        #expect(sections[0].rows.map(\.id) == ["e2"])
    }

    @Test func theNewestSavedListWinsForAnEpisodeListedTwice() throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let store = SavedSeasonStore(store: h.store)
        try store.save([SavedSeason(from: Self.season(1, [Self.episode("e1", number: 1)]), stillPaths: [:])], seriesID: "s1")
        // e1 was renumbered into season 2.
        try store.save([SavedSeason(from: Self.season(2, [Self.episode("e1", season: 2, number: 1)]), stillPaths: [:])], seriesID: "s1")

        let sections = SavedSeasonRows.sections(
            seriesID: "s1",
            saved: store.load(seriesID: "s1"),
            entries: [Self.episodeEntry("e1", season: 1, number: 1, state: .downloaded)],
            savedStore: store,
            positions: LocalPositionStore(store: h.store)
        )
        #expect(sections.map(\.seasonNumber) == [2])
    }

    @Test func theDownloadsTabGroupsEpisodesUnderTheirSeries() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var other = Self.episodeEntry("o1", season: 1, number: 1, state: .downloaded)
        other.details.title = .episode(
            series: DownloadedSeries(id: "s2", title: "Andor"),
            episode: DownloadedEpisode(id: "o1", seasonNumber: 1, episodeNumber: 1, title: "", runtimeMinutes: 40, overview: "")
        )
        try h.store.save([
            Self.episodeEntry("x1", season: 0, number: 1, state: .downloaded),
            DownloadEngineHarness.movie("m1", state: .paused),
            Self.episodeEntry("e3", season: 2, number: 1, state: .downloaded),
            other,
            Self.episodeEntry("e1", season: 1, number: 2, state: .downloaded),
        ])
        let model = DownloadsViewModel(engine: h.engine, store: h.store, freeSpace: { nil })
        await model.loadIfNeeded()

        // Groups keep the order of their first download; specials come last within a series.
        #expect(model.groups.map(\.id) == ["series:s1", "movie:m1", "series:s2"])
        guard case .series(let series, let episodes) = model.groups[0] else {
            Issue.record("expected a series group")
            return
        }
        #expect(series.title == "Severance")
        #expect(episodes.map(\.id) == ["episode:e1", "episode:e3", "episode:x1"])
    }

    @Test func theLaunchSweepRemovesUnusedSavedSeasonsAndStills() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let store = SavedSeasonStore(store: h.store)
        let keptStill = try store.saveStill(Self.stillBytes)
        let droppedStill = try store.saveStill(Self.stillBytes)
        let unusedStill = try store.saveStill(Self.stillBytes)
        let orphanStill = try store.saveStill(Self.stillBytes)
        try store.save([
            SavedSeason(from: Self.season(1, [Self.episode("e1", number: 1)]), stillPaths: ["e1": keptStill]),
            SavedSeason(from: Self.season(2, [Self.episode("e5", season: 2, number: 1)]), stillPaths: ["e5": droppedStill]),
        ], seriesID: "s1")
        try store.save(
            [SavedSeason(from: Self.season(1, [Self.episode("g1", number: 1)]), stillPaths: ["g1": unusedStill])],
            seriesID: "s2"
        )
        var entry = Self.episodeEntry("e1", season: 1, number: 1, state: .paused)
        entry.sourceURL = DownloadEngineHarness.sourceURL
        try h.store.save([entry])

        await h.makeEngine().launch()

        #expect(store.load(seriesID: "s1").map(\.seasonNumber) == [1])
        #expect(store.load(seriesID: "s2").isEmpty)
        let s2File = try #require(store.fileURL(seriesID: "s2"))
        #expect(!FileManager.default.fileExists(atPath: s2File.path))
        let files = try FileManager.default.contentsOfDirectory(atPath: h.store.folder.path)
        #expect(files.contains(keptStill))
        #expect(!files.contains(droppedStill))
        #expect(!files.contains(unusedStill))
        #expect(!files.contains(orphanStill))
        #expect(try h.saved().map(\.id) == ["episode:e1"])
    }

    @Test func aSignOutWhileAnEarlierSaveRunsDropsTheNextStartsSave() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let engine = h.engine!
        let owner = DownloadOwner(engine: engine, homeDirectory: h.home)
        let gate = StillGate()
        let e1 = Self.episode("e1", number: 1, still: "https://gw.example.test/still/hold?ticket=t")
        let e2 = Self.episode("e2", number: 2, still: "")
        let starter = DownloadStarter(
            client: FakeDetailsCinemaClient(downloadResponse: .success(Self.downloadResponse(e1))),
            engine: engine,
            store: h.store,
            capabilities: { Lumavault_Cinema_V1_PlaybackCapabilities() },
            loadArt: { url in
                if url.contains("/still/hold") {
                    await gate.wait()
                }
                return Self.stillBytes
            }
        )
        #expect(await starter.start(.episode(id: "e1"), season: Self.season(1, [e1])) == nil)
        await gate.waitUntilHeld()
        // Started again from the series page while the first save still waits on a still.
        h.engine.stop("episode:e1", reason: .expired)
        h.wifi.deliverCancellations()
        #expect(await starter.start(.episode(id: "e1"), season: Self.season(1, [e1, e2])) == nil)

        await owner.signOut(isSignedIn: true, client: nil)
        await gate.release()
        await starter.seasonSave?.value

        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
    }

    @Test func aSignOutBeforeAQueuedRefreshRunsSavesNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let engine = h.engine!
        let owner = DownloadOwner(engine: engine, homeDirectory: h.home)
        let gate = StillGate()
        let e1 = Self.episode("e1", number: 1, still: "https://gw.example.test/still/hold?ticket=t")
        let starter = DownloadStarter(
            client: FakeDetailsCinemaClient(downloadResponse: .success(Self.downloadResponse(e1))),
            engine: engine,
            store: h.store,
            capabilities: { Lumavault_Cinema_V1_PlaybackCapabilities() },
            loadArt: { url in
                if url.contains("/still/hold") {
                    await gate.wait()
                }
                return Self.stillBytes
            }
        )
        #expect(await starter.start(.episode(id: "e1"), season: Self.season(1, [e1])) == nil)
        await gate.waitUntilHeld()
        // A series page load queues a refresh behind the save still waiting on a still.
        starter.refreshSeasons([Self.season(1, [e1, Self.episode("e2", number: 2)])], seriesID: "s1")

        await owner.signOut(isSignedIn: true, client: nil)
        await gate.release()
        await starter.seasonSave?.value

        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
    }

    @Test func aSignOutWhileStillsLoadSavesNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let engine = h.engine!
        let owner = DownloadOwner(engine: engine, homeDirectory: h.home)
        let e1 = Self.episode("e1", number: 1)
        let starter = DownloadStarter(
            client: FakeDetailsCinemaClient(downloadResponse: .success(Self.downloadResponse(e1))),
            engine: engine,
            store: h.store,
            capabilities: { Lumavault_Cinema_V1_PlaybackCapabilities() },
            loadArt: { url in
                if url.contains("/still/") {
                    await owner.signOut(isSignedIn: true, client: nil)
                }
                return Self.stillBytes
            }
        )

        #expect(await starter.start(.episode(id: "e1"), season: Self.season(1, [e1])) == nil)
        await starter.seasonSave?.value

        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
    }
}

// Holds a still load until the test releases it.
actor StillGate {
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private var heldWaiters: [CheckedContinuation<Void, Never>] = []
    private var isReleased = false

    func wait() async {
        guard !isReleased else { return }
        await withCheckedContinuation { continuation in
            waiting.append(continuation)
            heldWaiters.forEach { $0.resume() }
            heldWaiters = []
        }
    }

    func waitUntilHeld() async {
        guard waiting.isEmpty else { return }
        await withCheckedContinuation { heldWaiters.append($0) }
    }

    func release() {
        isReleased = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
}
#endif
