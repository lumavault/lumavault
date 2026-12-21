// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Observation

// Starts a download from a movie page or an episode row: asks the server for a 7-day master,
// saves the poster beside the index, and hands the entry to the engine.
@Observable
@MainActor
public final class DownloadStarter {
    public static let refusedMessage = "Can't download to this device yet."
    static let failedMessage = "Couldn't start this download."

    // Targets whose StartDownload call is under way.
    public private(set) var startingIDs: Set<String> = []

    @ObservationIgnored public let engine: DownloadEngine
    @ObservationIgnored public let store: DownloadIndexStore
    @ObservationIgnored private let client: any CinemaLibraryClient
    @ObservationIgnored private let capabilities: @MainActor () -> Lumavault_Cinema_V1_PlaybackCapabilities
    @ObservationIgnored private let loadPoster: @Sendable (String) async -> Data?

    public init(
        client: any CinemaLibraryClient,
        engine: DownloadEngine,
        store: DownloadIndexStore,
        capabilities: @escaping @MainActor () -> Lumavault_Cinema_V1_PlaybackCapabilities = {
            ApplePlaybackCapabilities.current()
        },
        loadPoster: @escaping @Sendable (String) async -> Data? = { url in
            await SignedArtLoader.shared.loadData(for: url)
        }
    ) {
        self.client = client
        self.engine = engine
        self.store = store
        self.capabilities = capabilities
        self.loadPoster = loadPoster
    }

    // Opens the person's downloads in the engine, so pages show each title's state.
    public func activate() async {
        await engine.activate(store)
    }

    public func entry(for target: PlaybackTarget) -> DownloadEntry? {
        guard isOpen else { return nil }
        return engine.entry(target.id)
    }

    // Set when the person's index exists but can't be read, so nothing can be added to it.
    public var isIndexUnreadable: Bool {
        isOpen && engine.isIndexUnreadable
    }

    private var isOpen: Bool {
        engine.store?.folder == store.folder
    }

    public func isStarting(_ target: PlaybackTarget) -> Bool {
        startingIDs.contains(target.id)
    }

    // Returns a message to show when the download could not start.
    public func start(_ target: PlaybackTarget) async -> String? {
        guard !startingIDs.contains(target.id) else { return nil }
        startingIDs.insert(target.id)
        defer { startingIDs.remove(target.id) }

        await activate()
        guard isOpen, !engine.isIndexUnreadable else { return Self.failedMessage }
        // A sign-out, a person switch or lost access while this start waits deletes the
        // folder and reopens it; the start must not bring the download back.
        let openCount = engine.openCount
        var isCurrent: Bool { engine.openCount == openCount }
        guard !isListed(target) else { return nil }

        let response: Lumavault_Cinema_V1_StartDownloadResponse
        do {
            response = try await client.startDownload(target: target, capabilities: capabilities())
        } catch let error as ConnectError where error.code == .failedPrecondition {
            return Self.refusedMessage
        } catch {
            return UserFacingError.message(for: error, fallback: Self.failedMessage)
        }
        guard response.hasMaster, let sourceURL = URL(string: response.master.url),
              let details = Self.details(from: response, target: target) else {
            return Self.failedMessage
        }

        let posterURL = response.hasMovie ? response.movie.posterURL : response.series.posterURL
        let posterData = posterURL.isEmpty ? nil : await loadPoster(posterURL)
        // Another page may have started this title meanwhile.
        guard isCurrent, !isListed(target) else { return nil }
        let posterPath = savePoster(posterData)
        let entry = DownloadEntry(
            target: target,
            mediaFileID: response.mediaFileID,
            state: .waiting,
            sourceURL: sourceURL,
            expiresAt: response.master.hasExpiresAt ? response.master.expiresAt.date : nil,
            posterPath: posterPath,
            details: details
        )
        do {
            try await engine.start(entry)
            return nil
        } catch {
            if let posterURL = store.posterURL(for: entry) {
                try? FileManager.default.removeItem(at: posterURL)
            }
            return Self.failedMessage
        }
    }

    public func pause(_ target: PlaybackTarget) {
        engine.pause(target.id)
    }

    public func resume(_ target: PlaybackTarget) async {
        await engine.resume(target.id)
    }

    // Returns a message to show when the download could not be deleted.
    public func delete(_ target: PlaybackTarget) async -> String? {
        guard let entry = entry(for: target) else { return nil }
        guard await engine.delete(entry) else {
            return engine.errorMessage ?? DownloadEngine.deleteFailedMessage
        }
        return nil
    }

    // Listed and not stopped: a stopped download is what Download again replaces.
    private func isListed(_ target: PlaybackTarget) -> Bool {
        guard let entry = entry(for: target) else { return false }
        return entry.state != .stopped
    }

    // A fresh name each time, because starting over deletes the old entry's poster after this
    // one is written.
    private func savePoster(_ data: Data?) -> String {
        guard let data else { return "" }
        let name = "poster-\(UUID().uuidString)"
        do {
            try FileManager.default.createDirectory(
                at: store.folder,
                withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
            )
            try data.write(
                to: store.folder.appending(path: name, directoryHint: .notDirectory),
                options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
            )
            return name
        } catch {
            return ""
        }
    }

    static func details(
        from response: Lumavault_Cinema_V1_StartDownloadResponse,
        target: PlaybackTarget
    ) -> OfflineDetails? {
        let title: DownloadedTitle
        switch target {
        case .movie:
            guard response.hasMovie else { return nil }
            let movie = response.movie
            title = .movie(DownloadedMovie(
                id: movie.id,
                title: movie.title,
                releaseYear: movie.releaseYear,
                runtimeMinutes: movie.runtimeMinutes,
                overview: movie.overview
            ))
        case .episode:
            guard response.hasSeries, response.hasEpisode else { return nil }
            let episode = response.episode
            title = .episode(
                series: DownloadedSeries(id: response.series.id, title: response.series.title),
                episode: DownloadedEpisode(
                    id: episode.id,
                    seasonNumber: episode.seasonNumber,
                    episodeNumber: episode.episodeNumber,
                    title: episode.title,
                    runtimeMinutes: episode.runtimeMinutes,
                    overview: episode.overview
                )
            )
        }
        return OfflineDetails(
            title: title,
            audioTracks: response.audioTracks.map {
                DownloadedAudioTrack(
                    id: $0.id,
                    language: $0.language,
                    label: $0.label,
                    codec: $0.codec,
                    channels: $0.channels,
                    isDefault: $0.isDefault
                )
            },
            originalLanguage: response.originalLanguage
        )
    }
}
#endif
