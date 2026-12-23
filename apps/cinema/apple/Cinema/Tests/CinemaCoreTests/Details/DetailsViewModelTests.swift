@testable import CinemaCore
import Connect
import Foundation
import LumaVaultSDK
import SwiftProtobuf
import Testing

@Suite
struct DetailsViewModelTests {
    @Test @MainActor func movieDetailShowsPlayOrResumeAndTogglesWatched() async {
        var movie = Lumavault_Cinema_V1_Movie()
        movie.id = "m-1"
        movie.title = "Dune"
        movie.releaseYear = 2021
        movie.runtimeMinutes = 155
        movie.progress.positionMs = 1_200_000
        movie.progress.durationMs = 9_300_000
        movie.progress.finished = false
        movie.available = true

        var getRes = Lumavault_Cinema_V1_GetMovieResponse()
        getRes.movie = movie

        let client = FakeDetailsCinemaClient(movieResponse: .success(getRes))
        let viewModel = MovieDetailViewModel(movieID: "m-1", client: client)

        await viewModel.loadIfNeeded()
        guard case .loaded(let initial) = viewModel.state else {
            Issue.record("Expected loaded movie")
            return
        }
        #expect(initial.isResumable == true)
        #expect(initial.isWatched == false)
        #expect(initial.isAvailable == true)

        await viewModel.toggleWatched()
        guard case .loaded(let watched) = viewModel.state else {
            Issue.record("Expected loaded movie after toggle")
            return
        }
        #expect(watched.isWatched == true)
        #expect(watched.isResumable == false)
        #expect(client.lastWatchedCall() == WatchedCall(target: .movie(id: "m-1"), watched: true))
    }

    @Test @MainActor func movieDetailLoadsANotAvailableMovie() async {
        var movie = Lumavault_Cinema_V1_Movie()
        movie.id = "m-gone"
        movie.title = "Arrival"
        movie.progress.positionMs = 600_000
        movie.progress.durationMs = 6_000_000

        var getRes = Lumavault_Cinema_V1_GetMovieResponse()
        getRes.movie = movie

        let viewModel = MovieDetailViewModel(
            movieID: "m-gone",
            client: FakeDetailsCinemaClient(movieResponse: .success(getRes))
        )
        await viewModel.loadIfNeeded()
        guard case .loaded(let model) = viewModel.state else {
            Issue.record("Expected loaded movie")
            return
        }
        // The page keeps metadata and progress but offers no Play.
        #expect(model.isAvailable == false)
        #expect(model.title == "Arrival")
        #expect(model.isResumable == true)
    }

    @Test @MainActor func movieDetailMapsNotFoundErrorCleanly() async {
        let client = FakeDetailsCinemaClient(
            movieResponse: .failure(ConnectError(code: .notFound, message: "movie not found"))
        )
        let viewModel = MovieDetailViewModel(movieID: "missing", client: client)
        await viewModel.loadIfNeeded()
        #expect(viewModel.state == .notFound)
    }

    @Test func seriesSortsSpecialsLastAndPicksRightNextEpisode() {
        var series = Lumavault_Cinema_V1_Series()
        series.id = "s-1"
        series.title = "Show"

        var specials = Lumavault_Cinema_V1_Season()
        specials.seasonNumber = 0
        var specialEp = Lumavault_Cinema_V1_Episode()
        specialEp.id = "s0e1"
        specialEp.seasonNumber = 0
        specialEp.episodeNumber = 1
        specials.episodes = [specialEp]

        var season1 = Lumavault_Cinema_V1_Season()
        season1.seasonNumber = 1
        var s1e1 = Lumavault_Cinema_V1_Episode()
        s1e1.id = "s1e1"
        s1e1.seasonNumber = 1
        s1e1.episodeNumber = 1
        var s1e2 = Lumavault_Cinema_V1_Episode()
        s1e2.id = "s1e2"
        s1e2.seasonNumber = 1
        s1e2.episodeNumber = 2
        season1.episodes = [s1e2, s1e1]

        // API sends Season 0 first; sorting must place Season 1 first and Specials last.
        series.seasons = [specials, season1]

        let sorted = SeriesOrdering.sortedSeasons(from: series)
        #expect(sorted.map(\.seasonNumber) == [1, 0])
        #expect(sorted[0].episodes.map(\.id) == ["s1e1", "s1e2"])
        #expect(SeriesOrdering.seasonLabel(0) == "Specials")
        #expect(SeriesOrdering.seasonLabel(1) == "Season 1")

        // Unstarted series starts at S1 E1, never Specials.
        let freshNext = SeriesOrdering.nextEpisode(in: series)
        #expect(freshNext?.episode.id == "s1e1")
        #expect(freshNext?.isResume == false)

        // Finished S1 E1 advances to S1 E2.
        series.seasons[1].episodes[1].progress.finished = true
        let afterE1 = SeriesOrdering.nextEpisode(in: series)
        #expect(afterE1?.episode.id == "s1e2")
        #expect(afterE1?.isResume == false)

        // Most recently updated in-progress episode wins for Resume.
        series.seasons[1].episodes[0].progress.positionMs = 45_000
        series.seasons[1].episodes[0].progress.durationMs = 3_000_000
        series.seasons[1].episodes[0].progress.finished = false
        series.seasons[1].episodes[0].progress.updatedAt = Google_Protobuf_Timestamp(date: Date(timeIntervalSince1970: 200))
        let resumed = SeriesOrdering.nextEpisode(in: series)
        #expect(resumed?.episode.id == "s1e2")
        #expect(resumed?.isResume == true)
    }

    @Test @MainActor func seriesDetailSwitchesSeasons() async {
        var series = Lumavault_Cinema_V1_Series()
        series.id = "s-1"
        series.title = "Andor"

        var s1 = Lumavault_Cinema_V1_Season()
        s1.seasonNumber = 1
        var e1 = Lumavault_Cinema_V1_Episode()
        e1.id = "ep-1"
        e1.seasonNumber = 1
        e1.episodeNumber = 1
        e1.progress.finished = true
        s1.episodes = [e1]

        var s2 = Lumavault_Cinema_V1_Season()
        s2.seasonNumber = 2
        var e2 = Lumavault_Cinema_V1_Episode()
        e2.id = "ep-2"
        e2.seasonNumber = 2
        e2.episodeNumber = 1
        s2.episodes = [e2]

        series.seasons = [s1, s2]

        var getRes = Lumavault_Cinema_V1_GetSeriesResponse()
        getRes.series = series

        let client = FakeDetailsCinemaClient(seriesResponse: .success(getRes))
        let viewModel = SeriesDetailViewModel(seriesID: "s-1", client: client)

        await viewModel.loadIfNeeded()
        // Defaults to Season 2 because S1 E1 is already finished and next episode is S2 E1.
        #expect(viewModel.selectedSeasonNumber == 2)
        #expect(viewModel.activeSeason?.episodes.map(\.id) == ["ep-2"])

        viewModel.selectSeason(1)
        #expect(viewModel.activeSeason?.episodes.map(\.id) == ["ep-1"])

    }

    #if !os(tvOS)
    @Test @MainActor func onlyAnAvailableMovieOffersDownload() async {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        for available in [true, false] {
            var response = Lumavault_Cinema_V1_GetMovieResponse()
            response.movie.id = "m1"
            response.movie.available = available
            let client = FakeDetailsCinemaClient(movieResponse: .success(response))
            let viewModel = MovieDetailViewModel(
                movieID: "m1",
                client: client,
                downloads: DownloadStarterTests.starter(h, client: client)
            )
            await viewModel.loadIfNeeded()
            #expect(viewModel.offersDownload == available)
            #expect(viewModel.download == nil)
        }

        var response = Lumavault_Cinema_V1_GetMovieResponse()
        response.movie.id = "m1"
        response.movie.available = true
        let withoutDownloads = MovieDetailViewModel(
            movieID: "m1",
            client: FakeDetailsCinemaClient(movieResponse: .success(response))
        )
        await withoutDownloads.loadIfNeeded()
        #expect(withoutDownloads.offersDownload == false)
    }

    @Test @MainActor func aMovieDownloadStartsAndARefusalShowsItsMessage() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var movie = Lumavault_Cinema_V1_GetMovieResponse()
        movie.movie.id = "m1"
        movie.movie.available = true

        let client = FakeDetailsCinemaClient(
            movieResponse: .success(movie),
            downloadResponse: .success(DownloadStarterTests.movieResponse())
        )
        let viewModel = MovieDetailViewModel(movieID: "m1", client: client, downloads: DownloadStarterTests.starter(h, client: client))
        await viewModel.loadIfNeeded()
        await viewModel.startDownload()
        #expect(viewModel.actionError == nil)
        #expect(viewModel.download?.state == .waiting)
        #expect(try h.saved().map(\.id) == ["movie:m1"])

        let refusing = FakeDetailsCinemaClient(
            movieResponse: .success(movie),
            downloadResponse: .failure(ConnectError(code: .failedPrecondition, message: "no playable variant"))
        )
        let refused = MovieDetailViewModel(movieID: "m2", client: refusing, downloads: DownloadStarterTests.starter(h, client: refusing))
        await refused.loadIfNeeded()
        await refused.startDownload()
        #expect(refused.actionError == "Can't download to this device yet.")
        #expect(refused.download == nil)
    }

    @Test @MainActor func aMovieAsksWhichQualityAndDownloadAgainKeepsIt() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = FakeDetailsCinemaClient(
            optionsResponse: .success(FakeDetailsCinemaClient.downloadOptions([.qualityTier1080P, .qualityTier720P])),
            downloadResponse: .success(DownloadStarterTests.movieResponse())
        )
        let viewModel = MovieDetailViewModel(movieID: "m1", client: client, downloads: DownloadStarterTests.starter(h, client: client))

        await viewModel.startDownload()
        let question = try #require(viewModel.downloadQuestion)
        #expect(client.startedDownloads().isEmpty)
        await viewModel.answer(question, with: .p720)
        #expect(viewModel.downloadQuestion == nil)
        #expect(viewModel.download?.state == .waiting)

        h.engine.stop("movie:m1", reason: .fileChanged)
        h.wifi.deliverCancellations()
        await viewModel.startDownload()
        #expect(viewModel.downloadQuestion == nil)
        #expect(client.requestedDownloadQualities() == [.qualityTier720P, .qualityTier720P])
    }

    @Test @MainActor func anEpisodeAsksWhichQualityAndDownloadAgainKeepsIt() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let episode = SavedSeasonTests.episode("e1", season: 2, number: 3)
        let client = FakeDetailsCinemaClient(
            seriesResponse: .success(SavedSeasonTests.seriesResponse([SavedSeasonTests.season(2, [episode])])),
            optionsResponse: .success(FakeDetailsCinemaClient.downloadOptions([.qualityTier1080P, .qualityTier720P])),
            downloadResponse: .success(SavedSeasonTests.downloadResponse(episode))
        )
        let viewModel = SeriesDetailViewModel(seriesID: "s1", client: client, downloads: DownloadStarterTests.starter(h, client: client))
        await viewModel.loadIfNeeded()

        await viewModel.startDownload(episode)
        let question = try #require(viewModel.downloadQuestion)
        #expect(question.episode?.id == "e1")
        await viewModel.answer(question, with: .p720)
        #expect(viewModel.downloadQuestion == nil)
        #expect(viewModel.actionError == nil)
        #expect(viewModel.download(for: episode)?.state == .waiting)
        // The question keeps the season, so the answer saves it for offline use.
        await viewModel.downloads?.seasonSave?.value
        #expect(SavedSeasonStore(store: h.store).load(seriesID: "s1").map(\.seasonNumber) == [2])

        h.engine.stop("episode:e1", reason: .fileChanged)
        h.wifi.deliverCancellations()
        await viewModel.startDownload(episode)
        #expect(viewModel.downloadQuestion == nil)
        #expect(client.requestedDownloadQualities() == [.qualityTier720P, .qualityTier720P])
        await viewModel.downloads?.seasonSave?.value
    }

    @Test @MainActor func aRefusalAfterTheQuestionNamesTheEpisode() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let episode = SavedSeasonTests.episode("e1", season: 2, number: 3)
        let client = FakeDetailsCinemaClient(
            seriesResponse: .success(SavedSeasonTests.seriesResponse([SavedSeasonTests.season(2, [episode])])),
            optionsResponse: .success(FakeDetailsCinemaClient.downloadOptions([.qualityTier1080P, .qualityTier720P])),
            downloadResponse: .failure(ConnectError(code: .failedPrecondition, message: "no playable variant"))
        )
        let viewModel = SeriesDetailViewModel(seriesID: "s1", client: client, downloads: DownloadStarterTests.starter(h, client: client))
        await viewModel.loadIfNeeded()

        await viewModel.startDownload(episode)
        await viewModel.answer(try #require(viewModel.downloadQuestion), with: .p720)

        #expect(viewModel.actionError == "S2 E3: Can't download to this device yet.")
        #expect(!viewModel.isStartingDownload(episode))
    }

    @Test @MainActor func aDownloadKeepsItsControlAfterTheMovieLeavesTheLibrary() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie("m1"))

        var response = Lumavault_Cinema_V1_GetMovieResponse()
        response.movie.id = "m1"
        response.movie.available = false
        let client = FakeDetailsCinemaClient(movieResponse: .success(response))
        let viewModel = MovieDetailViewModel(movieID: "m1", client: client, downloads: DownloadStarterTests.starter(h, client: client))
        await viewModel.loadIfNeeded()
        #expect(viewModel.offersDownload)
        #expect(viewModel.download?.id == "movie:m1")
    }

    @Test @MainActor func onlyAvailableEpisodesOfferDownload() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var available = Lumavault_Cinema_V1_Episode()
        available.id = "e1"
        available.available = true
        var gone = Lumavault_Cinema_V1_Episode()
        gone.id = "e2"

        var download = DownloadStarterTests.movieResponse()
        download.clearMovie()
        download.series.id = "s1"
        download.episode.id = "e1"
        let client = FakeDetailsCinemaClient(downloadResponse: .success(download))
        let viewModel = SeriesDetailViewModel(seriesID: "s1", client: client, downloads: DownloadStarterTests.starter(h, client: client))
        await viewModel.loadIfNeeded()

        #expect(viewModel.offersDownload(available))
        #expect(!viewModel.offersDownload(gone))

        await viewModel.startDownload(available)
        #expect(viewModel.actionError == nil)
        #expect(viewModel.download(for: available)?.state == .waiting)
        #expect(client.startedDownloads() == [.episode(id: "e1")])
    }

    @Test @MainActor func anEpisodeRefusalNamesTheEpisode() async {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var episode = Lumavault_Cinema_V1_Episode()
        episode.id = "e1"
        episode.seasonNumber = 2
        episode.episodeNumber = 3
        episode.available = true
        let client = FakeDetailsCinemaClient(
            downloadResponse: .failure(ConnectError(code: .failedPrecondition, message: "no playable variant"))
        )
        let viewModel = SeriesDetailViewModel(seriesID: "s1", client: client, downloads: DownloadStarterTests.starter(h, client: client))

        await viewModel.startDownload(episode)
        #expect(viewModel.actionError == "S2 E3: Can't download to this device yet.")
    }
    #endif
}

struct WatchedCall: Equatable, Sendable {
    let target: PlaybackTarget
    let watched: Bool
}

struct MyListCall: Equatable, Sendable {
    let kind: Lumavault_Cinema_V1_CatalogKind
    let tmdbID: Int32
    let onList: Bool
}

// Shared with the download starter and card menu tests.
final class FakeDetailsCinemaClient: CinemaLibraryClient, @unchecked Sendable {
    private let lock = NSLock()
    private let movieResponse: Result<Lumavault_Cinema_V1_GetMovieResponse, Error>
    private let seriesResponse: Result<Lumavault_Cinema_V1_GetSeriesResponse, Error>
    private let optionsResponse: Result<Lumavault_Cinema_V1_GetDownloadOptionsResponse, Error>
    private let downloadResponse: Result<Lumavault_Cinema_V1_StartDownloadResponse, Error>
    // Runs while getSeries is waiting, to act out something happening during the load.
    var beforeSeriesReturns: (@MainActor () async -> Void)?
    // The same for getDownloadOptions.
    var beforeOptionsReturn: (@MainActor () async -> Void)?
    private var optionsTargets: [PlaybackTarget] = []
    private var watchedCall: WatchedCall?
    private var downloadTargets: [PlaybackTarget] = []
    private var downloadQualities: [Lumavault_Cinema_V1_QualityTier] = []
    private var recordedMyListCalls: [MyListCall] = []
    private var myListIDs: Result<Lumavault_Cinema_V1_GetMyListIdsResponse, Error> =
        .success(Lumavault_Cinema_V1_GetMyListIdsResponse())
    // Thrown by SetWatched and the My List changes when set.
    private var changeError: Error?

    init(
        movieResponse: Result<Lumavault_Cinema_V1_GetMovieResponse, Error> = .success(Lumavault_Cinema_V1_GetMovieResponse()),
        seriesResponse: Result<Lumavault_Cinema_V1_GetSeriesResponse, Error> = .success(Lumavault_Cinema_V1_GetSeriesResponse()),
        optionsResponse: Result<Lumavault_Cinema_V1_GetDownloadOptionsResponse, Error> = .success(downloadOptions([.qualityTier1080P])),
        downloadResponse: Result<Lumavault_Cinema_V1_StartDownloadResponse, Error> = .success(Lumavault_Cinema_V1_StartDownloadResponse())
    ) {
        self.movieResponse = movieResponse
        self.seriesResponse = seriesResponse
        self.optionsResponse = optionsResponse
        self.downloadResponse = downloadResponse
    }

    static func downloadOptions(
        _ qualities: [Lumavault_Cinema_V1_QualityTier],
        hdr: Bool = false
    ) -> Lumavault_Cinema_V1_GetDownloadOptionsResponse {
        var response = Lumavault_Cinema_V1_GetDownloadOptionsResponse()
        response.options = qualities.map { quality in
            var option = Lumavault_Cinema_V1_DownloadOption()
            option.quality = quality
            option.sizeBytes = 1_000_000
            option.hdr = hdr
            return option
        }
        return response
    }

    func requestedOptions() -> [PlaybackTarget] {
        lock.withLock { optionsTargets }
    }

    func lastWatchedCall() -> WatchedCall? {
        lock.withLock { watchedCall }
    }

    func startedDownloads() -> [PlaybackTarget] {
        lock.withLock { downloadTargets }
    }

    func requestedDownloadQualities() -> [Lumavault_Cinema_V1_QualityTier] {
        lock.withLock { downloadQualities }
    }

    func myListCalls() -> [MyListCall] {
        lock.withLock { recordedMyListCalls }
    }

    func setMyListIDs(_ result: Result<Lumavault_Cinema_V1_GetMyListIdsResponse, Error>) {
        lock.withLock { myListIDs = result }
    }

    func setChangeError(_ error: Error?) {
        lock.withLock { changeError = error }
    }

    func getHome() async throws -> Lumavault_Cinema_V1_GetHomeResponse {
        Lumavault_Cinema_V1_GetHomeResponse()
    }

    func listTitles(
        query: String,
        kind: Lumavault_Cinema_V1_CatalogKind,
        pageSize: Int32,
        pageToken: String
    ) async throws -> Lumavault_Cinema_V1_ListTitlesResponse {
        Lumavault_Cinema_V1_ListTitlesResponse()
    }

    func getMovie(movieID: String) async throws -> Lumavault_Cinema_V1_GetMovieResponse {
        try movieResponse.get()
    }

    func getSeries(seriesID: String) async throws -> Lumavault_Cinema_V1_GetSeriesResponse {
        if let hook = beforeSeriesReturns {
            await hook()
        }
        return try seriesResponse.get()
    }

    func getPlayback(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetPlaybackResponse {
        Lumavault_Cinema_V1_GetPlaybackResponse()
    }

    func getDownloadOptions(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetDownloadOptionsResponse {
        lock.withLock { optionsTargets.append(target) }
        if let hook = beforeOptionsReturn {
            await hook()
        }
        return try optionsResponse.get()
    }

    func startDownload(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_StartDownloadResponse {
        lock.withLock {
            downloadTargets.append(target)
            downloadQualities.append(capabilities.maxQuality)
        }
        return try downloadResponse.get()
    }

    func getPlaybackFile(target: PlaybackTarget) async throws -> String {
        ""
    }

    func reportProgress(
        target: PlaybackTarget,
        positionMs: UInt64,
        durationMs: UInt64,
        watchedAt: Date?
    ) async throws -> Lumavault_Cinema_V1_ReportProgressResponse {
        Lumavault_Cinema_V1_ReportProgressResponse()
    }

    func setWatched(
        target: PlaybackTarget,
        watched: Bool
    ) async throws -> Lumavault_Cinema_V1_SetWatchedResponse {
        try lock.withLock {
            if let changeError { throw changeError }
            watchedCall = WatchedCall(target: target, watched: watched)
        }
        var res = Lumavault_Cinema_V1_SetWatchedResponse()
        res.progress.finished = watched
        return res
    }

    func getMyListIDs() async throws -> Lumavault_Cinema_V1_GetMyListIdsResponse {
        try lock.withLock { try myListIDs.get() }
    }

    func addToMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {
        try recordMyList(title, onList: true)
    }

    func removeFromMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {
        try recordMyList(title, onList: false)
    }

    private func recordMyList(_ title: Lumavault_Cinema_V1_TmdbTitleRef, onList: Bool) throws {
        try lock.withLock {
            if let changeError { throw changeError }
            recordedMyListCalls.append(MyListCall(kind: title.kind, tmdbID: title.tmdbID, onList: onList))
        }
    }
}
