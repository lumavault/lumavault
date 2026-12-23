import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Observation

public struct BrowseCard: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let subtitle: String
    public let posterURL: String
    public let route: CinemaDetailRoute
    public let menu: CardMenuSubject

    public init(
        id: String,
        title: String,
        subtitle: String,
        posterURL: String,
        route: CinemaDetailRoute,
        menu: CardMenuSubject
    ) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.posterURL = posterURL
        self.route = route
        self.menu = menu
    }
}

@Observable
@MainActor
public final class CinemaBrowseViewModel {
    public static let defaultPageSize: Int32 = 30

    public private(set) var segment: BrowseSegment
    public private(set) var searchQuery = ""
    public private(set) var items: [BrowseCard] = []
    public private(set) var isLoadingInitial = false
    public private(set) var isLoadingMore = false
    public private(set) var nextPageToken: String?
    public private(set) var errorMessage: String?
    public private(set) var loadMoreError: String?

    private let client: any CinemaLibraryClient
    private let pageSize: Int32
    private let debounceDuration: Duration
    private var requestGeneration = 0
    private var hasLoadedOnce = false
    private var debounceTask: Task<Void, Never>?

    public init(
        client: any CinemaLibraryClient,
        initialSegment: BrowseSegment = .movies,
        pageSize: Int32 = CinemaBrowseViewModel.defaultPageSize,
        debounceDuration: Duration = .milliseconds(250)
    ) {
        self.client = client
        self.segment = initialSegment
        self.pageSize = pageSize
        self.debounceDuration = debounceDuration
    }

    public var hasMore: Bool {
        guard let token = nextPageToken else { return false }
        return !token.isEmpty
    }

    public var trimmedQuery: String {
        searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public func loadIfNeeded() async {
        guard !hasLoadedOnce else { return }
        await reload()
    }

    public func setSegment(_ newSegment: BrowseSegment) async {
        guard newSegment != segment || !hasLoadedOnce else { return }
        debounceTask?.cancel()
        segment = newSegment
        await reload()
    }

    public func updateSearch(_ query: String) {
        guard query != searchQuery else { return }
        searchQuery = query
        debounceTask?.cancel()
        debounceTask = Task { [weak self] in
            guard let self else { return }
            if self.debounceDuration > .zero {
                try? await Task.sleep(for: self.debounceDuration)
            }
            guard !Task.isCancelled else { return }
            // Clear the reference before fetching so performReload does not cancel this running task.
            self.debounceTask = nil
            await self.performReload()
        }
    }

    public func submitSearch() async {
        debounceTask?.cancel()
        debounceTask = nil
        await performReload()
    }

    public func reload() async {
        debounceTask?.cancel()
        debounceTask = nil
        await performReload()
    }

    private func performReload() async {
        requestGeneration += 1
        let generation = requestGeneration
        let activeSegment = segment
        let query = trimmedQuery

        isLoadingInitial = true
        isLoadingMore = false
        errorMessage = nil
        loadMoreError = nil

        do {
            let page = try await fetchPage(segment: activeSegment, query: query, pageToken: "")
            guard generation == requestGeneration else { return }
            items = deduplicated(page.cards)
            nextPageToken = page.nextToken.isEmpty ? nil : page.nextToken
            hasLoadedOnce = true
            isLoadingInitial = false
        } catch let error as ConnectError {
            guard generation == requestGeneration else { return }
            isLoadingInitial = false
            errorMessage = UserFacingError.message(for: error, fallback: "Could not load the library.")
        } catch {
            guard generation == requestGeneration else { return }
            isLoadingInitial = false
            errorMessage = UserFacingError.message(for: error, fallback: "Could not load the library.")
        }
    }

    // Rereads the pages on screen after watch state changed elsewhere, so each card's menu is
    // current. A failed reread keeps what is shown.
    public func refresh() async {
        guard hasLoadedOnce, !isLoadingInitial else { return }
        let generation = requestGeneration
        let activeSegment = segment
        let query = trimmedQuery
        do {
            var cards: [BrowseCard] = []
            var token = ""
            repeat {
                let page = try await fetchPage(segment: activeSegment, query: query, pageToken: token)
                guard generation == requestGeneration else { return }
                cards = appendUnique(existing: cards, incoming: page.cards)
                token = page.nextToken
            } while !token.isEmpty && cards.count < items.count
            guard !isLoadingMore else { return }
            items = cards
            nextPageToken = token.isEmpty ? nil : token
        } catch {
            return
        }
    }

    public func loadMoreIfNeeded(currentItemID: String) async {
        guard let index = items.firstIndex(where: { $0.id == currentItemID }) else { return }
        let thresholdIndex = max(items.count - 6, 0)
        if index >= thresholdIndex {
            await loadMore()
        }
    }

    public func loadMore() async {
        guard !isLoadingInitial, !isLoadingMore, let token = nextPageToken, !token.isEmpty else {
            return
        }
        let generation = requestGeneration
        let activeSegment = segment
        let query = trimmedQuery

        isLoadingMore = true
        loadMoreError = nil

        do {
            let page = try await fetchPage(segment: activeSegment, query: query, pageToken: token)
            guard generation == requestGeneration else { return }
            items = appendUnique(existing: items, incoming: page.cards)
            nextPageToken = page.nextToken.isEmpty ? nil : page.nextToken
            isLoadingMore = false
        } catch let error as ConnectError {
            guard generation == requestGeneration else { return }
            isLoadingMore = false
            loadMoreError = UserFacingError.message(for: error, fallback: "Could not load more titles.")
        } catch {
            guard generation == requestGeneration else { return }
            isLoadingMore = false
            loadMoreError = UserFacingError.message(for: error, fallback: "Could not load more titles.")
        }
    }

    private func fetchPage(
        segment: BrowseSegment,
        query: String,
        pageToken: String
    ) async throws -> (cards: [BrowseCard], nextToken: String) {
        let kind: Lumavault_Cinema_V1_CatalogKind
        switch segment {
        case .movies: kind = .movie
        case .series: kind = .series
        }
        let response = try await client.listTitles(
            query: query,
            kind: kind,
            pageSize: pageSize,
            pageToken: pageToken
        )
        let cards = response.items.compactMap { entry -> BrowseCard? in
            switch entry.item {
            case .movie(let movie):
                return BrowseCard(
                    id: "movie:\(movie.id)",
                    title: movie.title,
                    subtitle: movie.releaseYear > 0 ? String(movie.releaseYear) : "",
                    posterURL: movie.posterURL.isEmpty ? movie.backdropURL : movie.posterURL,
                    route: .movie(id: movie.id),
                    menu: .movie(movie)
                )
            case .series(let series):
                return BrowseCard(
                    id: "series:\(series.id)",
                    title: series.title,
                    subtitle: series.firstAirYear > 0 ? String(series.firstAirYear) : "",
                    posterURL: series.posterURL.isEmpty ? series.backdropURL : series.posterURL,
                    route: .series(id: series.id),
                    menu: .series(series)
                )
            case nil:
                return nil
            }
        }
        return (cards, response.nextPageToken)
    }

    private func deduplicated(_ incoming: [BrowseCard]) -> [BrowseCard] {
        appendUnique(existing: [], incoming: incoming)
    }

    private func appendUnique(existing: [BrowseCard], incoming: [BrowseCard]) -> [BrowseCard] {
        var seen = Set(existing.map(\.id))
        var merged = existing
        for card in incoming where seen.insert(card.id).inserted {
            merged.append(card)
        }
        return merged
    }
}
