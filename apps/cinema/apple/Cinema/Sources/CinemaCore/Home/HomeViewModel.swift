import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Observation

public enum HeroPrimaryAction: Equatable, Sendable {
    case play(PlaybackTarget)
    case openSeries(id: String)
}

public struct HeroSlide: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let overview: String
    public let meta: [String]
    public let backdropURL: String
    // Original-size backdrop drawn over backdropURL once loaded. Empty when backdropURL is the poster.
    public let backdropFullURL: String
    public let primaryAction: HeroPrimaryAction
    public let infoRoute: CinemaDetailRoute
    public let isResume: Bool

    public init(
        id: String,
        title: String,
        overview: String,
        meta: [String],
        backdropURL: String,
        backdropFullURL: String = "",
        primaryAction: HeroPrimaryAction,
        infoRoute: CinemaDetailRoute,
        isResume: Bool
    ) {
        self.id = id
        self.title = title
        self.overview = overview
        self.meta = meta
        self.backdropURL = backdropURL
        self.backdropFullURL = backdropFullURL
        self.primaryAction = primaryAction
        self.infoRoute = infoRoute
        self.isResume = isResume
    }
}

public enum ContinueWatchingAction: Equatable, Sendable {
    case play(PlaybackTarget)
    case openDetails(CinemaDetailRoute)
}

public struct ContinueWatchingCard: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let subtitle: String
    public let artURL: String
    public let progressFraction: Double
    public let target: PlaybackTarget
    public let detailRoute: CinemaDetailRoute?
    // False when the title's file was removed from the library; metadata and progress stay.
    public let isAvailable: Bool
    public let menu: CardMenuSubject

    public init(
        id: String,
        title: String,
        subtitle: String,
        artURL: String,
        progressFraction: Double,
        target: PlaybackTarget,
        detailRoute: CinemaDetailRoute? = nil,
        isAvailable: Bool = true,
        menu: CardMenuSubject
    ) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.artURL = artURL
        self.progressFraction = progressFraction
        self.target = target
        self.detailRoute = detailRoute
        self.isAvailable = isAvailable
        self.menu = menu
    }

    // A not available title opens its details page, which shows it as not available.
    public var primaryAction: ContinueWatchingAction? {
        if isAvailable {
            return .play(target)
        }
        if let detailRoute {
            return .openDetails(detailRoute)
        }
        return nil
    }
}

public struct HomePosterCard: Identifiable, Equatable, Sendable {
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

// A shelf's cards. In-progress entries use landscape cards and every other title a poster card,
// whatever the shelf's kind.
public enum HomeShelfCards: Equatable, Sendable {
    case continueWatching([ContinueWatchingCard])
    case posters([HomePosterCard])

    public var isEmpty: Bool {
        switch self {
        case .continueWatching(let cards): cards.isEmpty
        case .posters(let cards): cards.isEmpty
        }
    }
}

public struct HomeShelf: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let cards: HomeShelfCards

    public init(id: String, title: String, cards: HomeShelfCards) {
        self.id = id
        self.title = title
        self.cards = cards
    }
}

public struct HomeContent: Equatable, Sendable {
    public let heroes: [HeroSlide]
    // In server order, with shelves that have no cards left out.
    public let shelves: [HomeShelf]

    public var isEmpty: Bool {
        heroes.isEmpty && shelves.isEmpty
    }
}

public enum HomeViewState: Equatable, Sendable {
    case loading
    case loaded(HomeContent)
    case empty
    case error(String)
}

@Observable
@MainActor
public final class CinemaHomeViewModel {
    public static let maxHeroes = 5

    public private(set) var state: HomeViewState = .loading
    public private(set) var isRefreshing = false

    private let client: any CinemaLibraryClient

    public init(client: any CinemaLibraryClient) {
        self.client = client
    }

    public func loadIfNeeded() async {
        if case .loaded = state {
            return
        }
        await load(showLoading: true)
    }

    public func refresh() async {
        await load(showLoading: false)
    }

    private func load(showLoading: Bool) async {
        if showLoading {
            state = .loading
        } else {
            isRefreshing = true
        }
        defer { isRefreshing = false }

        do {
            let response = try await client.getHome()
            let content = Self.buildContent(from: response)
            state = content.isEmpty ? .empty : .loaded(content)
        } catch let error as ConnectError {
            if case .loaded = state, !showLoading {
                return
            }
            state = .error(
                UserFacingError.message(for: error, fallback: "Could not load your Cinema library.")
            )
        } catch {
            if case .loaded = state, !showLoading {
                return
            }
            state = .error(
                UserFacingError.message(for: error, fallback: "Could not load your Cinema library.")
            )
        }
    }

    public static func buildContent(from response: Lumavault_Cinema_V1_GetHomeResponse) -> HomeContent {
        let continueWatchingItems = response.shelves.flatMap { shelf in
            shelf.items.compactMap { entry -> Lumavault_Cinema_V1_ContinueWatchingItem? in
                if case .continueWatching(let item) = entry.item { return item }
                return nil
            }
        }
        let resumeEpisodesBySeries = resumeEpisodeMap(from: continueWatchingItems)

        let heroes = response.heroes.prefix(maxHeroes).compactMap { item -> HeroSlide? in
            switch item.item {
            case .movie(let movie):
                let meta = [
                    movie.releaseYear > 0 ? String(movie.releaseYear) : "",
                    CinemaFormatting.runtime(minutes: movie.runtimeMinutes),
                ].filter { !$0.isEmpty }
                let progress = movie.hasProgress ? movie.progress : nil
                return HeroSlide(
                    id: "movie:\(movie.id)",
                    title: movie.title,
                    overview: movie.overview,
                    meta: meta,
                    backdropURL: movie.backdropURL.isEmpty ? movie.posterURL : movie.backdropURL,
                    backdropFullURL: movie.backdropURL.isEmpty ? "" : movie.backdropFullURL,
                    primaryAction: .play(.movie(id: movie.id)),
                    infoRoute: .movie(id: movie.id),
                    isResume: CinemaFormatting.canResume(progress)
                )

            case .series(let series):
                let meta = [
                    series.firstAirYear > 0 ? String(series.firstAirYear) : "",
                    CinemaFormatting.episodeCount(series.totalEpisodeCount),
                ].filter { !$0.isEmpty }
                let resumedEpisodeID = resumeEpisodesBySeries[series.id]
                let action: HeroPrimaryAction = resumedEpisodeID.map { .play(.episode(id: $0)) } ?? .openSeries(id: series.id)
                return HeroSlide(
                    id: "series:\(series.id)",
                    title: series.title,
                    overview: series.overview,
                    meta: meta,
                    backdropURL: series.backdropURL.isEmpty ? series.posterURL : series.backdropURL,
                    backdropFullURL: series.backdropURL.isEmpty ? "" : series.backdropFullURL,
                    primaryAction: action,
                    infoRoute: .series(id: series.id),
                    isResume: resumedEpisodeID != nil
                )

            case nil:
                return nil
            }
        }

        let shelves = response.shelves.enumerated().compactMap { index, shelf -> HomeShelf? in
            let cards = shelfCards(shelf.items, shelfIndex: index)
            guard !cards.isEmpty else { return nil }
            return HomeShelf(id: "shelf:\(index)", title: shelf.title, cards: cards)
        }

        return HomeContent(heroes: heroes, shelves: shelves)
    }

    // A shelf led by an in-progress entry renders as landscape cards, any other as posters. Items of
    // the other style are left out; the server never mixes them on one shelf.
    private static func shelfCards(
        _ items: [Lumavault_Cinema_V1_ShelfItem],
        shelfIndex: Int
    ) -> HomeShelfCards {
        let prefix = "shelf\(shelfIndex)"
        if case .continueWatching = items.first?.item {
            return .continueWatching(items.compactMap { item in
                guard case .continueWatching(let entry) = item.item else { return nil }
                return continueWatchingCard(entry)
            })
        }
        return .posters(items.compactMap { item in
            switch item.item {
            case .movie(let movie):
                return moviePosterCard(movie, prefix: prefix)
            case .series(let series):
                return seriesPosterCard(series, prefix: prefix)
            case .outsideTitle, .continueWatching, nil:
                return nil
            }
        })
    }

    private static func continueWatchingCard(
        _ entry: Lumavault_Cinema_V1_ContinueWatchingItem
    ) -> ContinueWatchingCard? {
        let progress = entry.hasProgress ? entry.progress : nil
        let fraction = CinemaFormatting.progressFraction(for: progress)
        switch entry.item {
        case .movie(let movie):
            let subtitle = [
                movie.releaseYear > 0 ? String(movie.releaseYear) : "",
                CinemaFormatting.runtime(minutes: movie.runtimeMinutes),
            ].filter { !$0.isEmpty }.joined(separator: " • ")
            let artURL = movie.backdropURL.isEmpty ? movie.posterURL : movie.backdropURL
            return ContinueWatchingCard(
                id: "cw:movie:\(movie.id)",
                title: movie.title,
                subtitle: subtitle,
                artURL: artURL,
                progressFraction: fraction,
                target: .movie(id: movie.id),
                detailRoute: .movie(id: movie.id),
                isAvailable: movie.available,
                menu: .movie(movie, progress: progress)
            )

        case .episode(let cwEpisode):
            guard cwEpisode.hasEpisode else { return nil }
            let episode = cwEpisode.episode
            let code = CinemaFormatting.episodeCode(
                season: episode.seasonNumber,
                episode: episode.episodeNumber
            )
            let subtitle = episode.title.isEmpty ? code : "\(code) • \(episode.title)"
            let artURL = firstNonEmpty([
                episode.stillURL,
                cwEpisode.seriesBackdropURL,
                cwEpisode.seriesPosterURL,
            ])
            return ContinueWatchingCard(
                id: "cw:episode:\(episode.id)",
                title: cwEpisode.seriesTitle,
                subtitle: subtitle,
                artURL: artURL,
                progressFraction: fraction,
                target: .episode(id: episode.id),
                detailRoute: cwEpisode.seriesID.isEmpty ? nil : .series(id: cwEpisode.seriesID),
                isAvailable: episode.available,
                menu: .episode(
                    id: episode.id,
                    seriesID: cwEpisode.seriesID.isEmpty ? nil : cwEpisode.seriesID,
                    watchState: WatchState(progress),
                    isAvailable: episode.available
                )
            )

        case nil:
            return nil
        }
    }

    private static func resumeEpisodeMap(
        from items: [Lumavault_Cinema_V1_ContinueWatchingItem]
    ) -> [String: String] {
        var result: [String: String] = [:]
        for entry in items {
            if case .episode(let cwEpisode) = entry.item,
               cwEpisode.hasEpisode,
               cwEpisode.episode.available,
               result[cwEpisode.seriesID] == nil {
                result[cwEpisode.seriesID] = cwEpisode.episode.id
            }
        }
        return result
    }

    private static func moviePosterCard(
        _ movie: Lumavault_Cinema_V1_Movie,
        prefix: String
    ) -> HomePosterCard {
        HomePosterCard(
            id: "\(prefix):movie:\(movie.id)",
            title: movie.title,
            subtitle: movie.releaseYear > 0 ? String(movie.releaseYear) : "",
            posterURL: movie.posterURL.isEmpty ? movie.backdropURL : movie.posterURL,
            route: .movie(id: movie.id),
            menu: .movie(movie)
        )
    }

    private static func seriesPosterCard(
        _ series: Lumavault_Cinema_V1_SeriesSummary,
        prefix: String
    ) -> HomePosterCard {
        HomePosterCard(
            id: "\(prefix):series:\(series.id)",
            title: series.title,
            subtitle: series.firstAirYear > 0 ? String(series.firstAirYear) : "",
            posterURL: series.posterURL.isEmpty ? series.backdropURL : series.posterURL,
            route: .series(id: series.id),
            menu: .series(series)
        )
    }

    private static func firstNonEmpty(_ candidates: [String]) -> String {
        candidates.first { !$0.isEmpty } ?? ""
    }
}
