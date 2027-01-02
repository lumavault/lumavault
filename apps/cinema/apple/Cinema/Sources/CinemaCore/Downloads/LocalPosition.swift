// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation
import LumaVaultSDK

// The device's own last position for each download: positions.json beside the index, so it
// goes with the person's folder.
public struct LocalPositionStore: Sendable {
    public static let fileName = "positions.json"
    // As on the server, a title watched this far starts over from the beginning.
    public static let finishedPercent: UInt64 = 95

    struct Saved: Codable, Equatable {
        var positionMs: UInt64
        var durationMs: UInt64
    }

    public let folder: URL

    public init(store: DownloadIndexStore) {
        self.folder = store.folder
    }

    var fileURL: URL {
        folder.appending(path: Self.fileName, directoryHint: .notDirectory)
    }

    // Where to resume this download on the device, or 0 when unwatched or finished.
    public func resumePosition(for target: PlaybackTarget) -> UInt64 {
        guard let saved = load()[target.id], saved.durationMs > 0,
              saved.positionMs * 100 < saved.durationMs * Self.finishedPercent else {
            return 0
        }
        return saved.positionMs
    }

    // Saves the position and drops those of downloads no longer listed, unless the list could
    // not be read. Writes only into an existing folder, which the index created with its file
    // protection and backup rule.
    public func save(target: PlaybackTarget, positionMs: UInt64, durationMs: UInt64, listed: Set<String>?) {
        guard FileManager.default.fileExists(atPath: folder.path) else { return }
        var all = load()
        if let listed {
            all = all.filter { listed.contains($0.key) }
        }
        all[target.id] = Saved(positionMs: positionMs, durationMs: durationMs)
        guard let data = try? JSONEncoder().encode(all) else { return }
        try? data.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func load() -> [String: Saved] {
        guard let data = try? Data(contentsOf: fileURL) else { return [:] }
        return (try? JSONDecoder().decode([String: Saved].self, from: data)) ?? [:]
    }
}

// Finds a person's finished downloads for the player and keeps their device positions.
@MainActor
public final class DownloadPlaybackSource: LocalPlaybackSource {
    public let store: DownloadIndexStore
    private let engine: DownloadEngine?
    private let positions: LocalPositionStore

    public init(store: DownloadIndexStore, engine: DownloadEngine?) {
        self.store = store
        self.engine = engine
        self.positions = LocalPositionStore(store: store)
    }

    public var serverTimeout: Duration {
        OfflineGate.viewerTimeout
    }

    // The engine's live list when it holds this person's downloads, else the saved index. Nil
    // when the index can't be read.
    private var readEntries: [DownloadEntry]? {
        if let engine, engine.store?.folder == store.folder {
            return engine.isIndexUnreadable ? nil : engine.entries
        }
        return try? store.load()
    }

    private var entries: [DownloadEntry] {
        readEntries ?? []
    }

    // Only a finished download whose asset is still on the device plays locally.
    private func playableAsset(_ entry: DownloadEntry) -> URL? {
        guard entry.state == .downloaded, let url = store.assetURL(for: entry),
              FileManager.default.fileExists(atPath: url.path) else {
            return nil
        }
        return url
    }

    public func item(for target: PlaybackTarget) -> LocalPlaybackItem? {
        guard let entry = entries.first(where: { $0.target == target }),
              let assetURL = playableAsset(entry) else {
            return nil
        }
        let details = entry.details
        let title: String
        let subtitle: String?
        let titleKey: String
        switch details.title {
        case .movie(let movie):
            title = movie.title
            subtitle = nil
            titleKey = PlaybackLabel.movieKey(movie.id)
        case .episode(let series, let episode):
            title = series.title
            subtitle = PlaybackLabel.episodeSubtitle(
                season: episode.seasonNumber,
                episode: episode.episodeNumber,
                title: episode.title
            )
            titleKey = PlaybackLabel.seriesKey(series.id)
        }
        return LocalPlaybackItem(
            assetURL: assetURL,
            title: title,
            subtitle: subtitle,
            artworkURL: store.posterURL(for: entry)?.absoluteString ?? "",
            audioTracks: details.audioTracks.map { track in
                var converted = Lumavault_Cinema_V1_AudioTrack()
                converted.id = track.id
                converted.language = track.language
                converted.label = track.label
                converted.codec = track.codec
                converted.channels = track.channels
                converted.isDefault = track.isDefault
                return converted
            },
            mainAudioLanguage: details.mainAudioLanguage ?? "",
            originalLanguage: details.originalLanguage,
            titleKey: titleKey,
            devicePositionMs: positions.resumePosition(for: target)
        )
    }

    // The next finished episode of the same series in season and episode order, skipping
    // episodes that are not downloaded.
    public func nextDownloadedEpisode(after target: PlaybackTarget) -> Lumavault_Cinema_V1_Episode? {
        let all = entries
        guard let current = all.first(where: { $0.target == target }),
              case .episode(let series, let episode) = current.details.title else {
            return nil
        }
        let order = { (episode: DownloadedEpisode) in (episode.seasonNumber, episode.episodeNumber) }
        let next = all.compactMap { entry -> DownloadedEpisode? in
            guard case .episode(let other, let candidate) = entry.details.title,
                  other.id == series.id,
                  order(candidate) > order(episode),
                  playableAsset(entry) != nil else {
                return nil
            }
            return candidate
        }.min { order($0) < order($1) }
        return next.map { downloaded in
            var converted = Lumavault_Cinema_V1_Episode()
            converted.id = downloaded.id
            converted.seasonNumber = downloaded.seasonNumber
            converted.episodeNumber = downloaded.episodeNumber
            converted.title = downloaded.title
            converted.overview = downloaded.overview
            return converted
        }
    }

    public func savePosition(target: PlaybackTarget, positionMs: UInt64, durationMs: UInt64) {
        positions.save(
            target: target,
            positionMs: positionMs,
            durationMs: durationMs,
            listed: readEntries.map { Set($0.map(\.id)) }
        )
    }
}
#endif
