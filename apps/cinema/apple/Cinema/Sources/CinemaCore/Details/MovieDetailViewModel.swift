import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Observation

public struct MovieDetailModel: Equatable, Sendable {
    public let id: String
    public let title: String
    public let overview: String
    public let releaseYear: UInt32
    public let runtimeMinutes: UInt32
    public let posterURL: String
    public let backdropURL: String
    public let backdropFullURL: String
    public var progress: Lumavault_Cinema_V1_WatchProgress?
    // False when the movie's file was removed from the library; metadata and progress stay.
    public let isAvailable: Bool

    public var isResumable: Bool {
        CinemaFormatting.canResume(progress)
    }

    public var isWatched: Bool {
        progress?.finished == true
    }

    public var progressFraction: Double {
        CinemaFormatting.progressFraction(for: progress)
    }

    public var meta: [String] {
        [
            releaseYear > 0 ? String(releaseYear) : "",
            CinemaFormatting.runtime(minutes: runtimeMinutes),
        ].filter { !$0.isEmpty }
    }

    public var heroBackdropURL: String {
        backdropURL.isEmpty ? posterURL : backdropURL
    }

    // Empty when the hero falls back to the poster, which has no full-size copy.
    public var heroBackdropFullURL: String {
        backdropURL.isEmpty ? "" : backdropFullURL
    }

    public init(from movie: Lumavault_Cinema_V1_Movie) {
        self.id = movie.id
        self.title = movie.title
        self.overview = movie.overview
        self.releaseYear = movie.releaseYear
        self.runtimeMinutes = movie.runtimeMinutes
        self.posterURL = movie.posterURL
        self.backdropURL = movie.backdropURL
        self.backdropFullURL = movie.backdropFullURL
        self.progress = movie.hasProgress ? movie.progress : nil
        self.isAvailable = movie.available
    }
}

public enum MovieDetailState: Equatable, Sendable {
    case loading
    case loaded(MovieDetailModel)
    case notFound
    case error(String)
}

@Observable
@MainActor
public final class MovieDetailViewModel {
    public let movieID: String
    public private(set) var state: MovieDetailState = .loading
    public private(set) var isUpdatingWatched = false
    public private(set) var actionError: String?

    private let client: any CinemaLibraryClient
    #if !os(tvOS)
    // Nil where this page offers no downloads.
    public private(set) var downloads: DownloadStarter?
    #endif

    public init(movieID: String, client: any CinemaLibraryClient) {
        self.movieID = movieID
        self.client = client
    }

    #if !os(tvOS)
    public convenience init(movieID: String, client: any CinemaLibraryClient, downloads: DownloadStarter?) {
        self.init(movieID: movieID, client: client)
        self.downloads = downloads
    }
    #endif

    public func loadIfNeeded() async {
        if case .loaded = state {
            return
        }
        await load(showLoading: true)
    }

    public func refresh() async {
        await load(showLoading: false)
    }

    public func toggleWatched() async {
        guard case .loaded(var model) = state, !isUpdatingWatched else {
            return
        }
        isUpdatingWatched = true
        actionError = nil
        defer { isUpdatingWatched = false }

        let nextWatched = !model.isWatched
        do {
            let response = try await client.setWatched(
                target: .movie(id: movieID),
                watched: nextWatched
            )
            model.progress = response.hasProgress ? response.progress : nil
            state = .loaded(model)
        } catch {
            actionError = UserFacingError.message(for: error, fallback: "Could not update watched status.")
        }
    }

    private func load(showLoading: Bool) async {
        if showLoading {
            state = .loading
        }
        actionError = nil
        do {
            let response = try await client.getMovie(movieID: movieID)
            guard response.hasMovie else {
                state = .notFound
                return
            }
            state = .loaded(MovieDetailModel(from: response.movie))
        } catch let error as ConnectError {
            if error.code == .notFound {
                state = .notFound
                return
            }
            if case .loaded = state, !showLoading {
                return
            }
            state = .error(UserFacingError.message(for: error, fallback: "Could not load this movie."))
        } catch {
            if case .loaded = state, !showLoading {
                return
            }
            state = .error(UserFacingError.message(for: error, fallback: "Could not load this movie."))
        }
    }
}

#if !os(tvOS)
extension MovieDetailViewModel {
    private var target: PlaybackTarget {
        .movie(id: movieID)
    }

    public var download: DownloadEntry? {
        downloads?.entry(for: target)
    }

    // Opens the person's downloads, alongside loading the movie, so the page shows its state.
    public func activateDownloads() async {
        await downloads?.activate()
    }

    // Available movies offer Download. One already on the device keeps its control after it
    // leaves the library, so it can still be deleted.
    public var offersDownload: Bool {
        guard let downloads, !downloads.isIndexUnreadable, case .loaded(let model) = state else { return false }
        return model.isAvailable || download != nil
    }

    public var isStartingDownload: Bool {
        downloads?.isStarting(target) == true
    }

    public func startDownload() async {
        guard let downloads else { return }
        actionError = nil
        actionError = await downloads.start(target)
    }

    public var downloadQuestion: DownloadQuestion? {
        downloads?.question
    }

    public func answer(_ question: DownloadQuestion, with quality: QualityCap) async {
        actionError = nil
        actionError = await downloads?.answer(question, with: quality)
    }

    public func cancel(_ question: DownloadQuestion) {
        downloads?.cancel(question)
    }

    public func pauseDownload() {
        downloads?.pause(target)
    }

    public func resumeDownload() async {
        await downloads?.resume(target)
    }

    public func deleteDownload() async {
        guard let downloads else { return }
        actionError = nil
        actionError = await downloads.delete(target)
    }
}
#endif
