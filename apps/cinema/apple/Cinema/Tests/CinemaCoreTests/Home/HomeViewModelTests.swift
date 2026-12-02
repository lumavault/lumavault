import CinemaCore
import Connect
import Foundation
import LumaVaultSDK
import Testing

@Suite
struct HomeViewModelTests {
    @Test @MainActor func mapsHeroesContinueWatchingAndPosterRoutes() async {
        var response = Lumavault_Cinema_V1_GetHomeResponse()

        var movie = Lumavault_Cinema_V1_Movie()
        movie.id = "m-1"
        movie.title = "Arrival"
        movie.overview = "Linguist meets visitors."
        movie.releaseYear = 2016
        movie.runtimeMinutes = 116
        movie.posterURL = "https://storage.example.com/v1/stream/m1-poster?token=t1"
        movie.progress.positionMs = 600_000
        movie.progress.durationMs = 6_960_000

        var resumedSeries = Lumavault_Cinema_V1_SeriesSummary()
        resumedSeries.id = "s-resumed"
        resumedSeries.title = "Severance"
        resumedSeries.firstAirYear = 2022
        resumedSeries.totalEpisodeCount = 9
        resumedSeries.backdropURL = "https://storage.example.com/v1/stream/s1-bg?token=t1"

        var unstartedSeries = Lumavault_Cinema_V1_SeriesSummary()
        unstartedSeries.id = "s-new"
        unstartedSeries.title = "Andor"
        unstartedSeries.firstAirYear = 2022
        unstartedSeries.totalEpisodeCount = 12

        var hero1 = Lumavault_Cinema_V1_CatalogItem()
        hero1.movie = movie
        var hero2 = Lumavault_Cinema_V1_CatalogItem()
        hero2.series = resumedSeries
        var hero3 = Lumavault_Cinema_V1_CatalogItem()
        hero3.series = unstartedSeries

        response.heroes = [hero1, hero2, hero3]
        response.recentlyAdded = [hero1, hero2]
        response.movies = [movie]
        response.series = [resumedSeries, unstartedSeries]

        var cwEpisode = Lumavault_Cinema_V1_ContinueWatchingEpisode()
        cwEpisode.seriesID = "s-resumed"
        cwEpisode.seriesTitle = "Severance"
        cwEpisode.seriesBackdropURL = "https://storage.example.com/v1/stream/s1-bg?token=t1"
        cwEpisode.episode.id = "ep-2"
        cwEpisode.episode.seasonNumber = 1
        cwEpisode.episode.episodeNumber = 2
        cwEpisode.episode.title = "Half Loop"

        var cwItem = Lumavault_Cinema_V1_ContinueWatchingItem()
        cwItem.episode = cwEpisode
        cwItem.progress.positionMs = 1_500_000
        cwItem.progress.durationMs = 3_000_000
        response.continueWatching = [cwItem]

        let client = FakeHomeCinemaClient(result: .success(response))
        let viewModel = CinemaHomeViewModel(client: client)
        await viewModel.loadIfNeeded()

        guard case .loaded(let content) = viewModel.state else {
            Issue.record("Expected loaded state")
            return
        }

        // Movie hero falls back to poster when backdrop is empty and plays directly.
        #expect(content.heroes.count == 3)
        #expect(content.heroes[0].backdropURL == movie.posterURL)
        #expect(content.heroes[0].primaryAction == .play(.movie(id: "m-1")))
        #expect(content.heroes[0].isResume == true)
        #expect(content.heroes[0].meta == ["2016", "1h 56m"])

        // Resumed series hero targets the in-progress episode; unstarted series opens Series Detail.
        #expect(content.heroes[1].primaryAction == .play(.episode(id: "ep-2")))
        #expect(content.heroes[1].isResume == true)
        #expect(content.heroes[2].primaryAction == .openSeries(id: "s-new"))
        #expect(content.heroes[2].isResume == false)
        #expect(content.heroes[2].backdropURL == "")

        // Continue Watching falls back to series backdrop when episode still is missing.
        #expect(content.continueWatching.count == 1)
        #expect(content.continueWatching[0].target == .episode(id: "ep-2"))
        #expect(content.continueWatching[0].subtitle == "S1 E2 • Half Loop")
        #expect(content.continueWatching[0].artURL == cwEpisode.seriesBackdropURL)
        #expect(content.continueWatching[0].progressFraction == 0.5)

        // Movie and series poster cards route to their detail screens.
        #expect(content.movies.first?.route == .movie(id: "m-1"))
        #expect(content.series.first?.route == .series(id: "s-resumed"))
    }

    @Test @MainActor func capsHeroesAtFiveAndShowsEmptyStateWhenLibraryIsEmpty() async {
        let emptyClient = FakeHomeCinemaClient(result: .success(Lumavault_Cinema_V1_GetHomeResponse()))
        let emptyVM = CinemaHomeViewModel(client: emptyClient)
        await emptyVM.loadIfNeeded()
        #expect(emptyVM.state == .empty)

        var manyResponse = Lumavault_Cinema_V1_GetHomeResponse()
        for idx in 1...7 {
            var item = Lumavault_Cinema_V1_CatalogItem()
            item.movie.id = "m-\(idx)"
            item.movie.title = "Movie \(idx)"
            manyResponse.heroes.append(item)
        }
        let content = CinemaHomeViewModel.buildContent(from: manyResponse)
        #expect(content.heroes.count == 5)
    }

    @Test @MainActor func exposesErrorWhenInitialLoadFails() async {
        let client = FakeHomeCinemaClient(
            result: .failure(ConnectError(code: .unavailable, message: "server offline"))
        )
        let viewModel = CinemaHomeViewModel(client: client)
        await viewModel.loadIfNeeded()
        #expect(viewModel.state == .error("server offline"))
    }
}

private final class FakeHomeCinemaClient: CinemaLibraryClient, Sendable {
    let result: Result<Lumavault_Cinema_V1_GetHomeResponse, Error>

    init(result: Result<Lumavault_Cinema_V1_GetHomeResponse, Error>) {
        self.result = result
    }

    func getHome() async throws -> Lumavault_Cinema_V1_GetHomeResponse {
        try result.get()
    }

    func listMovies(query: String, pageSize: Int32, pageToken: String) async throws -> Lumavault_Cinema_V1_ListMoviesResponse {
        Lumavault_Cinema_V1_ListMoviesResponse()
    }

    func listSeries(query: String, pageSize: Int32, pageToken: String) async throws -> Lumavault_Cinema_V1_ListSeriesResponse {
        Lumavault_Cinema_V1_ListSeriesResponse()
    }

    func getMovie(movieID: String) async throws -> Lumavault_Cinema_V1_GetMovieResponse {
        Lumavault_Cinema_V1_GetMovieResponse()
    }

    func getSeries(seriesID: String) async throws -> Lumavault_Cinema_V1_GetSeriesResponse {
        Lumavault_Cinema_V1_GetSeriesResponse()
    }

    func getPlayback(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetPlaybackResponse {
        Lumavault_Cinema_V1_GetPlaybackResponse()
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
        Lumavault_Cinema_V1_SetWatchedResponse()
    }
}
