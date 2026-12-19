import Foundation
import LumaVaultSDK
import Observation

public enum CinemaTab: Hashable, Sendable {
    case home
    case browse
    case search
    case account
    case downloads
}

public enum BrowseSegment: String, CaseIterable, Hashable, Sendable {
    case movies = "Movies"
    case series = "Series"
}

public enum CinemaDetailRoute: Hashable, Sendable {
    case movie(id: String)
    case series(id: String)
}

public enum PlaybackTarget: Codable, Hashable, Identifiable, Sendable {
    case movie(id: String)
    case episode(id: String)

    public var id: String {
        switch self {
        case .movie(let id):
            return "movie:\(id)"
        case .episode(let id):
            return "episode:\(id)"
        }
    }

    public var playableRef: Lumavault_Cinema_V1_PlayableRef {
        var ref = Lumavault_Cinema_V1_PlayableRef()
        switch self {
        case .movie(let id):
            ref.movieID = id
        case .episode(let id):
            ref.episodeID = id
        }
        return ref
    }
}

// Shared navigation and playback coordination state owned by the app shell.
// Feature screens read and mutate this router without editing shell files.
@Observable
@MainActor
public final class CinemaRouter {
    public var selectedTab: CinemaTab = .home
    public var browseSegment: BrowseSegment = .movies
    public var homePath: [CinemaDetailRoute] = []
    public var browsePath: [CinemaDetailRoute] = []
    public var searchPath: [CinemaDetailRoute] = []
    public var activePlayback: PlaybackTarget?
    public var isPlayerPresented = false
    public var isAccountPresented = false
    public private(set) var playbackRevision = 0

    public init() {}

    public func openBrowse(_ segment: BrowseSegment) {
        browseSegment = segment
        selectedTab = .browse
    }

    public func openMovie(_ id: String) {
        push(.movie(id: id))
    }

    public func openSeries(_ id: String) {
        push(.series(id: id))
    }

    public func play(_ target: PlaybackTarget) {
        activePlayback = target
        isPlayerPresented = true
    }

    public func presentExistingPlayer() {
        guard activePlayback != nil else { return }
        isPlayerPresented = true
    }

    public func hidePlayerUIForPictureInPicture() {
        isPlayerPresented = false
    }

    public func finishPlayback() {
        isPlayerPresented = false
        activePlayback = nil
        playbackRevision += 1
    }

    private func push(_ route: CinemaDetailRoute) {
        switch selectedTab {
        case .home:
            homePath.append(route)
        case .browse:
            browsePath.append(route)
        case .search:
            searchPath.append(route)
        case .account, .downloads:
            break
        }
    }
}
