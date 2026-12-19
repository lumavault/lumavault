import CinemaCore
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

    @Test @MainActor func seriesDetailSwitchesSeasonsAndTogglesEpisodeWatched() async {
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

        await viewModel.toggleEpisodeWatched(episodeID: "ep-1")
        #expect(client.lastWatchedCall() == WatchedCall(target: .episode(id: "ep-1"), watched: false))
        #expect(viewModel.activeSeason?.episodes.first?.progress.finished == false)
    }
}

private struct WatchedCall: Equatable, Sendable {
    let target: PlaybackTarget
    let watched: Bool
}

private final class FakeDetailsCinemaClient: CinemaLibraryClient, @unchecked Sendable {
    private let lock = NSLock()
    private let movieResponse: Result<Lumavault_Cinema_V1_GetMovieResponse, Error>
    private let seriesResponse: Result<Lumavault_Cinema_V1_GetSeriesResponse, Error>
    private var watchedCall: WatchedCall?

    init(
        movieResponse: Result<Lumavault_Cinema_V1_GetMovieResponse, Error> = .success(Lumavault_Cinema_V1_GetMovieResponse()),
        seriesResponse: Result<Lumavault_Cinema_V1_GetSeriesResponse, Error> = .success(Lumavault_Cinema_V1_GetSeriesResponse())
    ) {
        self.movieResponse = movieResponse
        self.seriesResponse = seriesResponse
    }

    func lastWatchedCall() -> WatchedCall? {
        lock.withLock { watchedCall }
    }

    func getHome() async throws -> Lumavault_Cinema_V1_GetHomeResponse {
        Lumavault_Cinema_V1_GetHomeResponse()
    }

    func listMovies(query: String, pageSize: Int32, pageToken: String) async throws -> Lumavault_Cinema_V1_ListMoviesResponse {
        Lumavault_Cinema_V1_ListMoviesResponse()
    }

    func listSeries(query: String, pageSize: Int32, pageToken: String) async throws -> Lumavault_Cinema_V1_ListSeriesResponse {
        Lumavault_Cinema_V1_ListSeriesResponse()
    }

    func getMovie(movieID: String) async throws -> Lumavault_Cinema_V1_GetMovieResponse {
        try movieResponse.get()
    }

    func getSeries(seriesID: String) async throws -> Lumavault_Cinema_V1_GetSeriesResponse {
        try seriesResponse.get()
    }

    func getPlayback(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetPlaybackResponse {
        Lumavault_Cinema_V1_GetPlaybackResponse()
    }

    func getPlaybackFile(target: PlaybackTarget) async throws -> String {
        ""
    }

    func reportProgress(
        target: PlaybackTarget,
        positionMs: UInt64,
        durationMs: UInt64
    ) async throws -> Lumavault_Cinema_V1_ReportProgressResponse {
        Lumavault_Cinema_V1_ReportProgressResponse()
    }

    func setWatched(
        target: PlaybackTarget,
        watched: Bool
    ) async throws -> Lumavault_Cinema_V1_SetWatchedResponse {
        lock.withLock { watchedCall = WatchedCall(target: target, watched: watched) }
        var res = Lumavault_Cinema_V1_SetWatchedResponse()
        res.progress.finished = watched
        return res
    }
}
