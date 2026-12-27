import Foundation
import LumaVaultSDK

// How far the person is through a movie or episode, as a card's menu needs it.
public enum WatchState: Equatable, Sendable {
    case unwatched
    case inProgress
    case watched

    public init(_ progress: Lumavault_Cinema_V1_WatchProgress?) {
        if progress?.finished == true {
            self = .watched
        } else if CinemaFormatting.canResume(progress) {
            self = .inProgress
        } else {
            self = .unwatched
        }
    }
}

// The titles on the caller's My List, by TMDB ID.
public struct MyListIDs: Equatable, Sendable {
    public var movies: Set<Int32>
    public var series: Set<Int32>

    public init(movies: Set<Int32> = [], series: Set<Int32> = []) {
        self.movies = movies
        self.series = series
    }

    public func contains(_ kind: Lumavault_Cinema_V1_CatalogKind, tmdbID: Int32) -> Bool {
        kind == .series ? series.contains(tmdbID) : movies.contains(tmdbID)
    }

    mutating func set(_ kind: Lumavault_Cinema_V1_CatalogKind, tmdbID: Int32, onList: Bool) {
        if kind == .series {
            if onList { series.insert(tmdbID) } else { series.remove(tmdbID) }
        } else {
            if onList { movies.insert(tmdbID) } else { movies.remove(tmdbID) }
        }
    }
}

// What a card or row stands for. Every screen showing the same kind gets the same menu.
public enum CardMenuSubject: Equatable, Sendable {
    case movie(id: String, tmdbID: Int32, watchState: WatchState, isAvailable: Bool)
    case series(id: String, tmdbID: Int32, isAvailable: Bool)
    // seriesID is nil on the series page, which needs no way back to itself.
    case episode(id: String, seriesID: String?, watchState: WatchState, isAvailable: Bool)
    // A row on the Downloads tab. route is nil offline, where title pages can't load, and
    // isOnDevice is false for a saved season's episode that was never downloaded.
    case download(target: PlaybackTarget, route: CinemaDetailRoute?, isPlayable: Bool, isOnDevice: Bool)
}

extension CardMenuSubject {
    // progress overrides the movie's own, for Continue Watching entries that carry it apart.
    public static func movie(
        _ movie: Lumavault_Cinema_V1_Movie,
        progress: Lumavault_Cinema_V1_WatchProgress? = nil
    ) -> CardMenuSubject {
        .movie(
            id: movie.id,
            tmdbID: movie.tmdbID,
            watchState: WatchState(progress ?? (movie.hasProgress ? movie.progress : nil)),
            isAvailable: movie.available
        )
    }

    public static func series(_ series: Lumavault_Cinema_V1_SeriesSummary) -> CardMenuSubject {
        .series(id: series.id, tmdbID: series.tmdbID, isAvailable: series.available)
    }

    public static func episode(
        _ episode: Lumavault_Cinema_V1_Episode,
        seriesID: String?
    ) -> CardMenuSubject {
        .episode(
            id: episode.id,
            seriesID: seriesID,
            watchState: WatchState(episode.hasProgress ? episode.progress : nil),
            isAvailable: episode.available
        )
    }
}

public enum CardMenuAction: Hashable, Sendable {
    case play(PlaybackTarget, fromBeginning: Bool)
    // Plays the series' next episode, which a card does not know until the series loads.
    case playNextEpisode(seriesID: String)
    case open(CinemaDetailRoute)
    case setWatched(PlaybackTarget, watched: Bool)
    case setOnMyList(Lumavault_Cinema_V1_CatalogKind, tmdbID: Int32, onList: Bool)
    case deleteDownload(PlaybackTarget)
}

public struct CardMenuItem: Identifiable, Equatable, Sendable {
    public let title: String
    public let systemImage: String
    public let action: CardMenuAction

    public var id: String { title }

    public var isDestructive: Bool {
        if case .deleteDownload = action { return true }
        return false
    }
}

public enum CardMenu {
    // The one list of actions for a kind of card, in display order. myList is nil while the
    // caller's list is unknown, which leaves its item out.
    public static func items(for subject: CardMenuSubject, myList: MyListIDs?) -> [CardMenuItem] {
        switch subject {
        case .movie(let id, let tmdbID, let watchState, let isAvailable):
            let target = PlaybackTarget.movie(id: id)
            return playItems(target, watchState: watchState, isAvailable: isAvailable)
                + [openItem(.movie(id: id))]
                + watchedItems(target, watchState: watchState)
                + myListItems(.movie, tmdbID: tmdbID, myList: myList)

        case .series(let id, let tmdbID, let isAvailable):
            let play = CardMenuItem(title: "Play", systemImage: "play.fill", action: .playNextEpisode(seriesID: id))
            return (isAvailable ? [play] : [])
                + [openItem(.series(id: id))]
                + myListItems(.series, tmdbID: tmdbID, myList: myList)

        case .episode(let id, let seriesID, let watchState, let isAvailable):
            let target = PlaybackTarget.episode(id: id)
            return playItems(target, watchState: watchState, isAvailable: isAvailable)
                + (seriesID.map { [openItem(.series(id: $0))] } ?? [])
                + watchedItems(target, watchState: watchState)

        case .download(let target, let route, let isPlayable, let isOnDevice):
            var items: [CardMenuItem] = []
            if isPlayable {
                items.append(CardMenuItem(
                    title: "Play",
                    systemImage: "play.fill",
                    action: .play(target, fromBeginning: false)
                ))
            }
            if let route {
                items.append(openItem(route))
            }
            if isOnDevice {
                items.append(CardMenuItem(
                    title: "Delete Download",
                    systemImage: "trash",
                    action: .deleteDownload(target)
                ))
            }
            return items
        }
    }

    private static func playItems(
        _ target: PlaybackTarget,
        watchState: WatchState,
        isAvailable: Bool
    ) -> [CardMenuItem] {
        guard isAvailable else { return [] }
        let isResume = watchState == .inProgress
        var items = [CardMenuItem(
            title: isResume ? "Resume" : "Play",
            systemImage: "play.fill",
            action: .play(target, fromBeginning: false)
        )]
        if isResume {
            items.append(CardMenuItem(
                title: "Start from Beginning",
                systemImage: "arrow.counterclockwise",
                action: .play(target, fromBeginning: true)
            ))
        }
        return items
    }

    private static func openItem(_ route: CinemaDetailRoute) -> CardMenuItem {
        switch route {
        case .movie:
            return CardMenuItem(title: "Go to Movie", systemImage: "film", action: .open(route))
        case .series:
            return CardMenuItem(title: "Go to Series", systemImage: "tv", action: .open(route))
        }
    }

    // A title in progress offers both: watched finishes it, unwatched clears its resume point.
    private static func watchedItems(_ target: PlaybackTarget, watchState: WatchState) -> [CardMenuItem] {
        var items: [CardMenuItem] = []
        if watchState != .watched {
            items.append(CardMenuItem(
                title: "Mark as Watched",
                systemImage: "checkmark.circle",
                action: .setWatched(target, watched: true)
            ))
        }
        if watchState != .unwatched {
            items.append(CardMenuItem(
                title: "Mark as Unwatched",
                systemImage: "arrow.uturn.backward",
                action: .setWatched(target, watched: false)
            ))
        }
        return items
    }

    private static func myListItems(
        _ kind: Lumavault_Cinema_V1_CatalogKind,
        tmdbID: Int32,
        myList: MyListIDs?
    ) -> [CardMenuItem] {
        guard let myList, tmdbID > 0 else { return [] }
        let onList = myList.contains(kind, tmdbID: tmdbID)
        return [CardMenuItem(
            title: onList ? "Remove from My List" : "Add to My List",
            systemImage: onList ? "minus.circle" : "plus.circle",
            action: .setOnMyList(kind, tmdbID: tmdbID, onList: !onList)
        )]
    }
}
