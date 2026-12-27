import CinemaCore
import Connect
import Foundation
import LumaVaultSDK
import Testing

@Suite
struct BrowseViewModelTests {
    @Test @MainActor func paginatesWithoutDuplicatesAndRecoversFromLoadMoreError() async {
        let client = FakeBrowseCinemaClient()
        let viewModel = CinemaBrowseViewModel(
            client: client,
            initialSegment: .movies,
            pageSize: 2,
            debounceDuration: .zero
        )

        await viewModel.loadIfNeeded()
        #expect(viewModel.items.map(\.title) == ["Arrival", "Blade Runner"])
        #expect(viewModel.items.first?.route == .movie(id: "m-1"))
        #expect(viewModel.hasMore == true)

        // First page-2 attempt fails; existing items stay intact and loadMoreError surfaces.
        client.setFailNextPage2(true)
        await viewModel.loadMore()
        #expect(viewModel.items.count == 2)
        #expect(viewModel.loadMoreError == "temporary failure")

        // Retry succeeds and deduplicates overlapping item m-2 from page 2.
        client.setFailNextPage2(false)
        await viewModel.loadMore()
        #expect(viewModel.items.map(\.title) == ["Arrival", "Blade Runner", "Dune"])
        #expect(viewModel.hasMore == false)
        #expect(viewModel.loadMoreError == nil)
    }

    @Test @MainActor func refreshRereadsThePagesOnScreen() async {
        let client = FakeBrowseCinemaClient()
        let viewModel = CinemaBrowseViewModel(
            client: client,
            initialSegment: .movies,
            pageSize: 2,
            debounceDuration: .zero
        )

        // Before the first load there is nothing on screen to reread.
        await viewModel.refresh()
        #expect(client.kinds().isEmpty)

        await viewModel.loadIfNeeded()
        await viewModel.loadMore()
        #expect(viewModel.items.map(\.title) == ["Arrival", "Blade Runner", "Dune"])
        #expect(viewModel.items.first?.menu == .movie(id: "m-1", tmdbID: 0, watchState: .unwatched, isAvailable: false))

        // Both loaded pages are read again, so the list keeps its length and place.
        await viewModel.refresh()
        #expect(client.kinds().count == 4)
        #expect(viewModel.items.map(\.title) == ["Arrival", "Blade Runner", "Dune"])
        #expect(viewModel.hasMore == false)

        // A failed reread keeps what is shown.
        client.setFailNextPage2(true)
        await viewModel.refresh()
        #expect(viewModel.items.map(\.title) == ["Arrival", "Blade Runner", "Dune"])
        #expect(viewModel.hasMore == false)
    }

    @Test @MainActor func switchesSegmentsAndDebouncedSearchResetsPagination() async throws {
        let client = FakeBrowseCinemaClient()
        let viewModel = CinemaBrowseViewModel(
            client: client,
            initialSegment: .movies,
            pageSize: 2,
            debounceDuration: .milliseconds(25)
        )

        await viewModel.loadIfNeeded()
        #expect(viewModel.items.count == 2)

        await viewModel.setSegment(.series)
        #expect(viewModel.segment == .series)
        #expect(viewModel.items.map(\.title) == ["Andor", "Severance"])
        #expect(viewModel.items.first?.route == .series(id: "s-1"))
        #expect(client.kinds() == [.movie, .series])

        viewModel.updateSearch("sev")
        // Poll instead of sleeping a fixed time: slow CI runners can take well over the debounce to run the fetch.
        let deadline = ContinuousClock.now + .seconds(5)
        while viewModel.items.count != 1, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(viewModel.items.map(\.title) == ["Severance"])
        #expect(viewModel.hasMore == false)
        #expect(client.lastSeriesQuery() == "sev")
    }
}

private final class FakeBrowseCinemaClient: CinemaLibraryClient, @unchecked Sendable {
    private let lock = NSLock()
    private var failNextPage2 = false
    private var recordedSeriesQuery = ""
    private var recordedKinds: [Lumavault_Cinema_V1_CatalogKind] = []

    func setFailNextPage2(_ value: Bool) {
        lock.withLock { failNextPage2 = value }
    }

    func lastSeriesQuery() -> String {
        lock.withLock { recordedSeriesQuery }
    }

    func kinds() -> [Lumavault_Cinema_V1_CatalogKind] {
        lock.withLock { recordedKinds }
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
        try Task.checkCancellation()
        lock.withLock { recordedKinds.append(kind) }
        switch kind {
        case .movie:
            return try moviePage(pageToken: pageToken)
        case .series:
            return seriesPage(query: query)
        default:
            return Lumavault_Cinema_V1_ListTitlesResponse()
        }
    }

    private func moviePage(pageToken: String) throws -> Lumavault_Cinema_V1_ListTitlesResponse {
        var res = Lumavault_Cinema_V1_ListTitlesResponse()
        if pageToken.isEmpty {
            var m1 = Lumavault_Cinema_V1_Movie()
            m1.id = "m-1"
            m1.title = "Arrival"
            m1.releaseYear = 2016
            var m2 = Lumavault_Cinema_V1_Movie()
            m2.id = "m-2"
            m2.title = "Blade Runner"
            m2.releaseYear = 1982
            res.items = [m1, m2].map(Self.item)
            res.nextPageToken = "cursor-2"
        } else if pageToken == "cursor-2" {
            if lock.withLock({ failNextPage2 }) {
                throw ConnectError(code: .unavailable, message: "temporary failure")
            }
            var duplicate = Lumavault_Cinema_V1_Movie()
            duplicate.id = "m-2"
            duplicate.title = "Blade Runner"
            var m3 = Lumavault_Cinema_V1_Movie()
            m3.id = "m-3"
            m3.title = "Dune"
            m3.releaseYear = 2021
            res.items = [duplicate, m3].map(Self.item)
            res.nextPageToken = ""
        }
        return res
    }

    private func seriesPage(query: String) -> Lumavault_Cinema_V1_ListTitlesResponse {
        lock.withLock { recordedSeriesQuery = query }
        var s1 = Lumavault_Cinema_V1_SeriesSummary()
        s1.id = "s-1"
        s1.title = "Andor"
        s1.firstAirYear = 2022
        var s2 = Lumavault_Cinema_V1_SeriesSummary()
        s2.id = "s-2"
        s2.title = "Severance"
        s2.firstAirYear = 2022

        let matching = query.isEmpty
            ? [s1, s2]
            : [s1, s2].filter { $0.title.localizedCaseInsensitiveContains(query) }
        var res = Lumavault_Cinema_V1_ListTitlesResponse()
        res.items = matching.map(Self.item)
        return res
    }

    private static func item(_ movie: Lumavault_Cinema_V1_Movie) -> Lumavault_Cinema_V1_CatalogItem {
        var item = Lumavault_Cinema_V1_CatalogItem()
        item.movie = movie
        return item
    }

    private static func item(_ series: Lumavault_Cinema_V1_SeriesSummary) -> Lumavault_Cinema_V1_CatalogItem {
        var item = Lumavault_Cinema_V1_CatalogItem()
        item.series = series
        return item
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

    func getDownloadOptions(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetDownloadOptionsResponse {
        Lumavault_Cinema_V1_GetDownloadOptionsResponse()
    }

    func startDownload(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_StartDownloadResponse {
        Lumavault_Cinema_V1_StartDownloadResponse()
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
        Lumavault_Cinema_V1_SetWatchedResponse()
    }

    func getMyListIDs() async throws -> Lumavault_Cinema_V1_GetMyListIdsResponse {
        Lumavault_Cinema_V1_GetMyListIdsResponse()
    }

    func addToMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {}

    func removeFromMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {}
}
