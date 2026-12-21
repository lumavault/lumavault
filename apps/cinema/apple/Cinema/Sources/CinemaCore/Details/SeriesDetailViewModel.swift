import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Observation

public struct NextEpisodeChoice: Equatable, Sendable {
    public let episode: Lumavault_Cinema_V1_Episode
    public let isResume: Bool

    public init(episode: Lumavault_Cinema_V1_Episode, isResume: Bool) {
        self.episode = episode
        self.isResume = isResume
    }
}

public enum SeriesOrdering {
    // Season 0 holds specials and appears after numbered seasons, matching Cinema web.
    public static func seasonOrder(_ seasonNumber: UInt32) -> UInt32 {
        seasonNumber == 0 ? UInt32.max : seasonNumber
    }

    public static func sortedSeasons(from series: Lumavault_Cinema_V1_Series) -> [Lumavault_Cinema_V1_Season] {
        series.seasons
            .sorted { seasonOrder($0.seasonNumber) < seasonOrder($1.seasonNumber) }
            .map { season in
                var sorted = season
                sorted.episodes = season.episodes.sorted { $0.episodeNumber < $1.episodeNumber }
                return sorted
            }
    }

    public static func seasonLabel(_ seasonNumber: UInt32) -> String {
        seasonNumber == 0 ? "Specials" : "Season \(seasonNumber)"
    }

    // Chooses the most recently updated in-progress episode, else the first episode after the
    // last finished one, else the very first episode in sorted season order.
    public static func nextEpisode(in series: Lumavault_Cinema_V1_Series) -> NextEpisodeChoice? {
        let episodes = sortedSeasons(from: series).flatMap(\.episodes)
        guard !episodes.isEmpty else { return nil }

        var resumable: Lumavault_Cinema_V1_Episode?
        var resumableUpdatedAt: TimeInterval = -1
        for episode in episodes {
            let progress = episode.hasProgress ? episode.progress : nil
            if CinemaFormatting.canResume(progress) {
                let updated = episode.progress.hasUpdatedAt ? episode.progress.updatedAt.date.timeIntervalSince1970 : 0
                if resumable == nil || updated > resumableUpdatedAt {
                    resumable = episode
                    resumableUpdatedAt = updated
                }
            }
        }
        if let resumable {
            return NextEpisodeChoice(episode: resumable, isResume: true)
        }

        if let lastFinishedIndex = episodes.lastIndex(where: { $0.hasProgress && $0.progress.finished }) {
            let nextIndex = lastFinishedIndex + 1
            if nextIndex < episodes.count {
                return NextEpisodeChoice(episode: episodes[nextIndex], isResume: false)
            }
        }

        return NextEpisodeChoice(episode: episodes[0], isResume: false)
    }
}

public struct SeriesDetailModel: Equatable, Sendable {
    public let id: String
    public let title: String
    public let overview: String
    public let firstAirYear: UInt32
    public let posterURL: String
    public let backdropURL: String
    public let backdropFullURL: String
    public let totalEpisodeCount: UInt32
    public var seasons: [Lumavault_Cinema_V1_Season]

    public var meta: [String] {
        [
            firstAirYear > 0 ? String(firstAirYear) : "",
            CinemaFormatting.episodeCount(totalEpisodeCount),
        ].filter { !$0.isEmpty }
    }

    public var heroBackdropURL: String {
        backdropURL.isEmpty ? posterURL : backdropURL
    }

    // Empty when the hero falls back to the poster, which has no full-size copy.
    public var heroBackdropFullURL: String {
        backdropURL.isEmpty ? "" : backdropFullURL
    }

    public var nextEpisode: NextEpisodeChoice? {
        var proto = Lumavault_Cinema_V1_Series()
        proto.seasons = seasons
        return SeriesOrdering.nextEpisode(in: proto)
    }

    public init(from series: Lumavault_Cinema_V1_Series) {
        self.id = series.id
        self.title = series.title
        self.overview = series.overview
        self.firstAirYear = series.firstAirYear
        self.posterURL = series.posterURL
        self.backdropURL = series.backdropURL
        self.backdropFullURL = series.backdropFullURL
        self.totalEpisodeCount = series.totalEpisodeCount
        self.seasons = SeriesOrdering.sortedSeasons(from: series)
    }
}

public enum SeriesDetailState: Equatable, Sendable {
    case loading
    case loaded(SeriesDetailModel)
    case notFound
    case error(String)
}

@Observable
@MainActor
public final class SeriesDetailViewModel {
    public let seriesID: String
    public private(set) var state: SeriesDetailState = .loading
    public var selectedSeasonNumber: UInt32?
    public private(set) var updatingEpisodeIDs: Set<String> = []
    public private(set) var actionError: String?

    private let client: any CinemaLibraryClient
    #if !os(tvOS)
    // Nil where this page offers no downloads.
    public private(set) var downloads: DownloadStarter?
    #endif

    public init(seriesID: String, client: any CinemaLibraryClient) {
        self.seriesID = seriesID
        self.client = client
    }

    #if !os(tvOS)
    public convenience init(seriesID: String, client: any CinemaLibraryClient, downloads: DownloadStarter?) {
        self.init(seriesID: seriesID, client: client)
        self.downloads = downloads
    }
    #endif

    public var activeSeason: Lumavault_Cinema_V1_Season? {
        guard case .loaded(let model) = state else { return nil }
        if let selectedSeasonNumber,
           let match = model.seasons.first(where: { $0.seasonNumber == selectedSeasonNumber }) {
            return match
        }
        return model.seasons.first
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

    public func selectSeason(_ seasonNumber: UInt32) {
        selectedSeasonNumber = seasonNumber
    }

    public func toggleEpisodeWatched(episodeID: String) async {
        guard case .loaded(var model) = state,
              !updatingEpisodeIDs.contains(episodeID) else {
            return
        }

        var currentWatched = false
        for season in model.seasons {
            if let match = season.episodes.first(where: { $0.id == episodeID }) {
                currentWatched = match.hasProgress && match.progress.finished
                break
            }
        }

        updatingEpisodeIDs.insert(episodeID)
        actionError = nil
        defer { updatingEpisodeIDs.remove(episodeID) }

        do {
            let response = try await client.setWatched(
                target: .episode(id: episodeID),
                watched: !currentWatched
            )
            for sIndex in model.seasons.indices {
                if let eIndex = model.seasons[sIndex].episodes.firstIndex(where: { $0.id == episodeID }) {
                    if response.hasProgress {
                        model.seasons[sIndex].episodes[eIndex].progress = response.progress
                    } else {
                        model.seasons[sIndex].episodes[eIndex].clearProgress()
                    }
                    break
                }
            }
            state = .loaded(model)
        } catch let error as ConnectError {
            actionError = UserFacingError.message(for: error, fallback: "Could not update watched status.")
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
            let response = try await client.getSeries(seriesID: seriesID)
            guard response.hasSeries else {
                state = .notFound
                return
            }
            let model = SeriesDetailModel(from: response.series)
            state = .loaded(model)
            #if !os(tvOS)
            downloads?.refreshSeasons(model.seasons, seriesID: model.id)
            #endif
            if selectedSeasonNumber == nil
                || !model.seasons.contains(where: { $0.seasonNumber == selectedSeasonNumber }) {
                selectedSeasonNumber = model.nextEpisode?.episode.seasonNumber ?? model.seasons.first?.seasonNumber
            }
        } catch let error as ConnectError {
            if error.code == .notFound {
                state = .notFound
                return
            }
            if case .loaded = state, !showLoading {
                return
            }
            state = .error(UserFacingError.message(for: error, fallback: "Could not load this series."))
        } catch {
            if case .loaded = state, !showLoading {
                return
            }
            state = .error(UserFacingError.message(for: error, fallback: "Could not load this series."))
        }
    }
}

#if !os(tvOS)
extension SeriesDetailViewModel {
    // Opens the person's downloads, alongside loading the series, so rows show their state.
    public func activateDownloads() async {
        await downloads?.activate()
    }

    public func download(for episode: Lumavault_Cinema_V1_Episode) -> DownloadEntry? {
        downloads?.entry(for: .episode(id: episode.id))
    }

    // Available episodes offer Download. One already on the device keeps its control after it
    // leaves the library, so it can still be deleted.
    public func offersDownload(_ episode: Lumavault_Cinema_V1_Episode) -> Bool {
        guard let downloads, !downloads.isIndexUnreadable else { return false }
        return episode.available || download(for: episode) != nil
    }

    public func isStartingDownload(_ episode: Lumavault_Cinema_V1_Episode) -> Bool {
        downloads?.isStarting(.episode(id: episode.id)) == true
    }

    public func startDownload(_ episode: Lumavault_Cinema_V1_Episode) async {
        guard let downloads else { return }
        actionError = nil
        actionError = Self.episodeMessage(
            await downloads.start(.episode(id: episode.id), season: loadedSeason(of: episode)),
            episode
        )
    }

    public func pauseDownload(_ episode: Lumavault_Cinema_V1_Episode) {
        downloads?.pause(.episode(id: episode.id))
    }

    public func resumeDownload(_ episode: Lumavault_Cinema_V1_Episode) async {
        await downloads?.resume(.episode(id: episode.id))
    }

    public func deleteDownload(_ episode: Lumavault_Cinema_V1_Episode) async {
        guard let downloads else { return }
        actionError = nil
        actionError = Self.episodeMessage(await downloads.delete(.episode(id: episode.id)), episode)
    }

    // The season holding the episode, as this page loaded it, for the saved season.
    private func loadedSeason(of episode: Lumavault_Cinema_V1_Episode) -> Lumavault_Cinema_V1_Season? {
        guard case .loaded(let model) = state else { return nil }
        return model.seasons.first { $0.episodes.contains { $0.id == episode.id } }
    }

    // The page shows one message for every row, so it names the episode.
    private static func episodeMessage(_ message: String?, _ episode: Lumavault_Cinema_V1_Episode) -> String? {
        message.map {
            "\(CinemaFormatting.episodeCode(season: episode.seasonNumber, episode: episode.episodeNumber)): \($0)"
        }
    }
}
#endif
