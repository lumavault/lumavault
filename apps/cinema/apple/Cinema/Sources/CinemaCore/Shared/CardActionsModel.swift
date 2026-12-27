import Foundation
import LumaVaultApple
import LumaVaultSDK
import Observation

// Builds and runs the menu every card shows, so each screen offers the same actions.
@Observable
@MainActor
public final class CardActionsModel {
    // Set when an action fails. The shell shows it and clears it.
    public var errorMessage: String?
    // Nil until loaded, which keeps the My List item out of menus.
    public private(set) var myList: MyListIDs?

    private let client: any CinemaLibraryClient
    private let router: CinemaRouter

    public init(client: any CinemaLibraryClient, router: CinemaRouter) {
        self.client = client
        self.router = router
    }

    // A failed load keeps the last known list.
    public func loadMyList() async {
        guard let response = try? await client.getMyListIDs() else { return }
        myList = MyListIDs(movies: Set(response.movieTmdbIds), series: Set(response.seriesTmdbIds))
    }

    public func items(for subject: CardMenuSubject) -> [CardMenuItem] {
        CardMenu.items(for: subject, myList: myList)
    }

    public func perform(_ action: CardMenuAction) async {
        errorMessage = nil
        switch action {
        case .play(let target, let fromBeginning):
            router.play(target, fromBeginning: fromBeginning)

        case .playNextEpisode(let seriesID):
            await playNextEpisode(seriesID: seriesID)

        case .open(let route):
            router.open(route)

        case .setWatched(let target, let watched):
            await change(fallback: "Could not update watched status.") {
                _ = try await self.client.setWatched(target: target, watched: watched)
            }

        case .setOnMyList(let kind, let tmdbID, let onList):
            var title = Lumavault_Cinema_V1_TmdbTitleRef()
            title.kind = kind
            title.tmdbID = tmdbID
            await change(fallback: "Could not update My List.") {
                if onList {
                    try await self.client.addToMyList(title: title)
                } else {
                    try await self.client.removeFromMyList(title: title)
                }
                self.myList?.set(kind, tmdbID: tmdbID, onList: onList)
            }

        case .deleteDownload:
            // The Downloads tab owns the device's files and confirms before deleting.
            break
        }
    }

    // An episode that is not available can't play, so its series page opens instead.
    private func playNextEpisode(seriesID: String) async {
        do {
            let playbackBefore = router.activePlayback
            let response = try await client.getSeries(seriesID: seriesID)
            // Something else started playing while the series loaded, so that keeps the player.
            guard router.activePlayback == playbackBefore else { return }
            if let next = SeriesOrdering.nextEpisode(in: response.series)?.episode, next.available {
                router.play(.episode(id: next.id))
            } else {
                router.open(.series(id: seriesID))
            }
        } catch {
            errorMessage = UserFacingError.message(for: error, fallback: "Could not load this series.")
        }
    }

    // Screens showing watch state or My List reload once the change is saved.
    private func change(fallback: String, _ work: () async throws -> Void) async {
        do {
            try await work()
            router.noteTitleStateChanged()
        } catch {
            errorMessage = UserFacingError.message(for: error, fallback: fallback)
        }
    }
}
