import CinemaCore
import Connect
import Foundation
import LumaVaultSDK
import Testing

@Suite
struct CardMenuTests {
    private func titles(_ subject: CardMenuSubject, myList: MyListIDs? = MyListIDs()) -> [String] {
        CardMenu.items(for: subject, myList: myList).map(\.title)
    }

    @Test func aMovieOffersItsActionsByWatchState() {
        func movie(_ state: WatchState) -> CardMenuSubject {
            .movie(id: "m-1", tmdbID: 11, watchState: state, isAvailable: true)
        }

        #expect(titles(movie(.unwatched)) == ["Play", "Go to Movie", "Mark as Watched", "Add to My List"])
        #expect(titles(movie(.inProgress)) == [
            "Resume", "Start from Beginning", "Go to Movie", "Mark as Watched", "Mark as Unwatched", "Add to My List",
        ])
        #expect(titles(movie(.watched)) == ["Play", "Go to Movie", "Mark as Unwatched", "Add to My List"])

        let items = CardMenu.items(for: movie(.inProgress), myList: MyListIDs())
        #expect(items.map(\.action) == [
            .play(.movie(id: "m-1"), fromBeginning: false),
            .play(.movie(id: "m-1"), fromBeginning: true),
            .open(.movie(id: "m-1")),
            .setWatched(.movie(id: "m-1"), watched: true),
            .setWatched(.movie(id: "m-1"), watched: false),
            .setOnMyList(.movie, tmdbID: 11, onList: true),
        ])
    }

    @Test func aTitleThatIsNotAvailableOffersNoPlay() {
        #expect(titles(.movie(id: "m-1", tmdbID: 11, watchState: .inProgress, isAvailable: false)) == [
            "Go to Movie", "Mark as Watched", "Mark as Unwatched", "Add to My List",
        ])
        #expect(titles(.series(id: "s-1", tmdbID: 22, isAvailable: false)) == ["Go to Series", "Add to My List"])
        #expect(titles(.episode(id: "e-1", seriesID: "s-1", watchState: .unwatched, isAvailable: false)) == [
            "Go to Series", "Mark as Watched",
        ])
    }

    @Test func aSeriesPlaysItsNextEpisode() {
        let items = CardMenu.items(for: .series(id: "s-1", tmdbID: 22, isAvailable: true), myList: MyListIDs())
        #expect(items.map(\.title) == ["Play", "Go to Series", "Add to My List"])
        #expect(items.first?.action == .playNextEpisode(seriesID: "s-1"))
    }

    @Test func anEpisodeLinksToItsSeriesOnlyAwayFromTheSeriesPage() {
        #expect(titles(.episode(id: "e-1", seriesID: "s-1", watchState: .inProgress, isAvailable: true)) == [
            "Resume", "Start from Beginning", "Go to Series", "Mark as Watched", "Mark as Unwatched",
        ])
        #expect(titles(.episode(id: "e-1", seriesID: nil, watchState: .watched, isAvailable: true)) == [
            "Play", "Mark as Unwatched",
        ])
    }

    @Test func myListItemFollowsTheListAndHidesWhileItIsUnknown() {
        let movie = CardMenuSubject.movie(id: "m-1", tmdbID: 11, watchState: .unwatched, isAvailable: true)
        let series = CardMenuSubject.series(id: "s-1", tmdbID: 11, isAvailable: true)
        let list = MyListIDs(movies: [11])

        // A movie and a series can share a TMDB ID, so each kind has its own list.
        #expect(titles(movie, myList: list).last == "Remove from My List")
        #expect(CardMenu.items(for: movie, myList: list).last?.action == .setOnMyList(.movie, tmdbID: 11, onList: false))
        #expect(titles(series, myList: list).last == "Add to My List")

        #expect(titles(movie, myList: nil) == ["Play", "Go to Movie", "Mark as Watched"])
        #expect(titles(.movie(id: "m-2", tmdbID: 0, watchState: .unwatched, isAvailable: true)) == [
            "Play", "Go to Movie", "Mark as Watched",
        ])
    }

    @Test func aDownloadRowOffersWhatItsStateAllows() {
        let target = PlaybackTarget.episode(id: "e-1")
        let online = CardMenu.items(
            for: .download(target: target, route: .series(id: "s-1"), isPlayable: true, isOnDevice: true),
            myList: nil
        )
        #expect(online.map(\.title) == ["Play", "Go to Series", "Delete Download"])
        #expect(online.map(\.isDestructive) == [false, false, true])

        // Offline there are no title pages, and a download under way can't play yet.
        #expect(titles(.download(target: target, route: nil, isPlayable: false, isOnDevice: true)) == ["Delete Download"])
        #expect(titles(.download(target: target, route: nil, isPlayable: false, isOnDevice: false)).isEmpty)
    }

    @Test func subjectsReadWatchStateFromTheServersModels() {
        var movie = Lumavault_Cinema_V1_Movie()
        movie.id = "m-1"
        movie.tmdbID = 11
        movie.available = true
        #expect(CardMenuSubject.movie(movie) == .movie(id: "m-1", tmdbID: 11, watchState: .unwatched, isAvailable: true))

        movie.progress.positionMs = 5_000
        #expect(CardMenuSubject.movie(movie) == .movie(id: "m-1", tmdbID: 11, watchState: .inProgress, isAvailable: true))

        var finished = Lumavault_Cinema_V1_WatchProgress()
        finished.finished = true
        #expect(
            CardMenuSubject.movie(movie, progress: finished)
                == .movie(id: "m-1", tmdbID: 11, watchState: .watched, isAvailable: true)
        )

        var episode = Lumavault_Cinema_V1_Episode()
        episode.id = "e-1"
        episode.progress.finished = true
        #expect(
            CardMenuSubject.episode(episode, seriesID: nil)
                == .episode(id: "e-1", seriesID: nil, watchState: .watched, isAvailable: false)
        )
    }

    #if !os(tvOS)
    @Test @MainActor func downloadSubjectsPointAtTheTitlesPageOnlyOnline() {
        let movie = DownloadEngineHarness.movie("m1", state: .downloaded)
        #expect(
            CardMenuSubject.download(movie, isOnline: true)
                == .download(target: .movie(id: "m1"), route: .movie(id: "m1"), isPlayable: true, isOnDevice: true)
        )

        let episode = SavedSeasonTests.episodeEntry("e1", season: 1, number: 1, state: .downloading)
        #expect(
            CardMenuSubject.download(episode, isOnline: false)
                == .download(target: .episode(id: "e1"), route: nil, isPlayable: false, isOnDevice: true)
        )
        #expect(
            CardMenuSubject.savedEpisode(id: "e2", seriesID: "s1", entry: nil, isOnline: true)
                == .download(target: .episode(id: "e2"), route: .series(id: "s1"), isPlayable: false, isOnDevice: false)
        )
    }
    #endif
}

@MainActor
@Suite
struct CardActionsModelTests {
    private func seriesResponse(nextAvailable: Bool) -> Lumavault_Cinema_V1_GetSeriesResponse {
        var first = Lumavault_Cinema_V1_Episode()
        first.id = "e-1"
        first.seasonNumber = 1
        first.episodeNumber = 1
        first.available = true
        first.progress.finished = true
        var second = Lumavault_Cinema_V1_Episode()
        second.id = "e-2"
        second.seasonNumber = 1
        second.episodeNumber = 2
        second.available = nextAvailable
        var season = Lumavault_Cinema_V1_Season()
        season.seasonNumber = 1
        season.episodes = [first, second]
        var response = Lumavault_Cinema_V1_GetSeriesResponse()
        response.series.id = "s-1"
        response.series.seasons = [season]
        return response
    }

    @Test func playAndOpenGoThroughTheRouter() async {
        let router = CinemaRouter()
        let model = CardActionsModel(client: FakeDetailsCinemaClient(), router: router)

        await model.perform(.play(.movie(id: "m-1"), fromBeginning: true))
        #expect(router.activePlayback == .movie(id: "m-1"))
        #expect(router.playsFromBeginning == true)

        await model.perform(.open(.series(id: "s-1")))
        #expect(router.homePath == [.series(id: "s-1")])
        #expect(router.playbackRevision == 0)
    }

    @Test func aSeriesCardPlaysTheNextEpisodeOrOpensItsPage() async {
        let router = CinemaRouter()
        let playable = CardActionsModel(
            client: FakeDetailsCinemaClient(seriesResponse: .success(seriesResponse(nextAvailable: true))),
            router: router
        )
        await playable.perform(.playNextEpisode(seriesID: "s-1"))
        #expect(router.activePlayback == .episode(id: "e-2"))
        #expect(router.homePath.isEmpty)

        let otherRouter = CinemaRouter()
        let missing = CardActionsModel(
            client: FakeDetailsCinemaClient(seriesResponse: .success(seriesResponse(nextAvailable: false))),
            router: otherRouter
        )
        await missing.perform(.playNextEpisode(seriesID: "s-1"))
        #expect(otherRouter.activePlayback == nil)
        #expect(otherRouter.homePath == [.series(id: "s-1")])

        let failing = CardActionsModel(
            client: FakeDetailsCinemaClient(
                seriesResponse: .failure(ConnectError(code: .unavailable, message: "server is down"))
            ),
            router: otherRouter
        )
        await failing.perform(.playNextEpisode(seriesID: "s-1"))
        #expect(failing.errorMessage == "server is down")
    }

    @Test func aSeriesCardLeavesAPlaybackThatStartedMeanwhile() async {
        let router = CinemaRouter()
        let client = FakeDetailsCinemaClient(seriesResponse: .success(seriesResponse(nextAvailable: true)))
        client.beforeSeriesReturns = { router.play(.movie(id: "m-1")) }
        let model = CardActionsModel(client: client, router: router)

        await model.perform(.playNextEpisode(seriesID: "s-1"))

        #expect(router.activePlayback == .movie(id: "m-1"))
        #expect(router.homePath.isEmpty)
    }

    // A title in Picture in Picture stays the active playback, and Play still replaces it.
    @Test func aSeriesCardPlaysOverAnEarlierPlayback() async {
        let router = CinemaRouter()
        let model = CardActionsModel(
            client: FakeDetailsCinemaClient(seriesResponse: .success(seriesResponse(nextAvailable: true))),
            router: router
        )
        router.play(.movie(id: "m-1"))
        router.hidePlayerUIForPictureInPicture()

        await model.perform(.playNextEpisode(seriesID: "s-1"))

        #expect(router.activePlayback == .episode(id: "e-2"))
    }

    @Test func markingWatchedSavesAndTellsScreensToReload() async {
        let client = FakeDetailsCinemaClient()
        let router = CinemaRouter()
        let model = CardActionsModel(client: client, router: router)

        await model.perform(.setWatched(.episode(id: "e-1"), watched: true))
        #expect(client.lastWatchedCall() == WatchedCall(target: .episode(id: "e-1"), watched: true))
        #expect(router.playbackRevision == 1)
        #expect(model.errorMessage == nil)

        client.setChangeError(ConnectError(code: .unavailable, message: "server is down"))
        await model.perform(.setWatched(.episode(id: "e-1"), watched: false))
        #expect(client.lastWatchedCall() == WatchedCall(target: .episode(id: "e-1"), watched: true))
        #expect(router.playbackRevision == 1)
        #expect(model.errorMessage == "server is down")
    }

    @Test func myListChangesSaveAndFlipTheMenuItem() async {
        let client = FakeDetailsCinemaClient()
        var ids = Lumavault_Cinema_V1_GetMyListIdsResponse()
        ids.seriesTmdbIds = [22]
        client.setMyListIDs(.success(ids))
        let router = CinemaRouter()
        let model = CardActionsModel(client: client, router: router)
        let movie = CardMenuSubject.movie(id: "m-1", tmdbID: 11, watchState: .unwatched, isAvailable: true)
        let series = CardMenuSubject.series(id: "s-1", tmdbID: 22, isAvailable: true)

        // Until the list loads, menus leave its item out.
        #expect(model.items(for: movie).map(\.title) == ["Play", "Go to Movie", "Mark as Watched"])

        await model.loadMyList()
        #expect(model.items(for: movie).last?.title == "Add to My List")
        #expect(model.items(for: series).last?.title == "Remove from My List")

        await model.perform(.setOnMyList(.movie, tmdbID: 11, onList: true))
        await model.perform(.setOnMyList(.series, tmdbID: 22, onList: false))
        #expect(client.myListCalls() == [
            MyListCall(kind: .movie, tmdbID: 11, onList: true),
            MyListCall(kind: .series, tmdbID: 22, onList: false),
        ])
        #expect(model.items(for: movie).last?.title == "Remove from My List")
        #expect(model.items(for: series).last?.title == "Add to My List")
        #expect(router.playbackRevision == 2)

        // A failed change leaves the list as it was, and a failed reload keeps the last one.
        client.setChangeError(ConnectError(code: .unavailable, message: "server is down"))
        await model.perform(.setOnMyList(.movie, tmdbID: 11, onList: false))
        #expect(model.items(for: movie).last?.title == "Remove from My List")
        #expect(model.errorMessage == "server is down")
        #expect(router.playbackRevision == 2)

        client.setMyListIDs(.failure(ConnectError(code: .unavailable, message: "server is down")))
        await model.loadMyList()
        #expect(model.myList == MyListIDs(movies: [11]))
    }
}
