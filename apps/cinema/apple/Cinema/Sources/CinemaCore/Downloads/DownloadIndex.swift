// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation

public enum DownloadState: String, Codable, Sendable {
    case waiting
    case downloading
    case paused
    case downloaded
    case stopped
}

public struct DownloadedMovie: Codable, Equatable, Sendable {
    public var id: String
    public var title: String
    public var releaseYear: UInt32
    public var runtimeMinutes: UInt32
    public var overview: String

    public init(id: String, title: String, releaseYear: UInt32, runtimeMinutes: UInt32, overview: String) {
        self.id = id
        self.title = title
        self.releaseYear = releaseYear
        self.runtimeMinutes = runtimeMinutes
        self.overview = overview
    }
}

public struct DownloadedSeries: Codable, Equatable, Sendable {
    public var id: String
    public var title: String

    public init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

public struct DownloadedEpisode: Codable, Equatable, Sendable {
    public var id: String
    public var seasonNumber: UInt32
    public var episodeNumber: UInt32
    public var title: String
    public var runtimeMinutes: UInt32
    public var overview: String

    public init(
        id: String,
        seasonNumber: UInt32,
        episodeNumber: UInt32,
        title: String,
        runtimeMinutes: UInt32,
        overview: String
    ) {
        self.id = id
        self.seasonNumber = seasonNumber
        self.episodeNumber = episodeNumber
        self.title = title
        self.runtimeMinutes = runtimeMinutes
        self.overview = overview
    }
}

public struct DownloadedAudioTrack: Codable, Equatable, Sendable {
    public var id: String
    public var language: String
    public var label: String
    public var codec: String
    public var channels: UInt32
    public var isDefault: Bool

    public init(id: String, language: String, label: String, codec: String, channels: UInt32, isDefault: Bool) {
        self.id = id
        self.language = language
        self.label = label
        self.codec = codec
        self.channels = channels
        self.isDefault = isDefault
    }
}

public enum DownloadedTitle: Codable, Equatable, Sendable {
    case movie(DownloadedMovie)
    case episode(series: DownloadedSeries, episode: DownloadedEpisode)
}

// What the app needs to show and play a download with no network.
public struct OfflineDetails: Codable, Equatable, Sendable {
    public var title: DownloadedTitle
    public var audioTracks: [DownloadedAudioTrack]
    public var originalLanguage: String

    public init(title: DownloadedTitle, audioTracks: [DownloadedAudioTrack], originalLanguage: String) {
        self.title = title
        self.audioTracks = audioTracks
        self.originalLanguage = originalLanguage
    }
}

public struct DownloadEntry: Codable, Equatable, Identifiable, Sendable {
    public var target: PlaybackTarget
    public var mediaFileID: String
    public var state: DownloadState
    // Share of the asset fetched so far, from 0 to 1.
    public var progress: Double
    public var bytesDownloaded: Int64
    // Relative to the home folder, because the app container path changes across updates
    // and restores. Empty until the download session names the asset.
    public var assetPath: String
    // Relative to the person's downloads folder. Empty when no poster was saved.
    public var posterPath: String
    public var details: OfflineDetails

    public var id: String { target.id }

    public init(
        target: PlaybackTarget,
        mediaFileID: String,
        state: DownloadState,
        progress: Double = 0,
        bytesDownloaded: Int64 = 0,
        assetPath: String = "",
        posterPath: String = "",
        details: OfflineDetails
    ) {
        self.target = target
        self.mediaFileID = mediaFileID
        self.state = state
        self.progress = progress
        self.bytesDownloaded = bytesDownloaded
        self.assetPath = assetPath
        self.posterPath = posterPath
        self.details = details
    }
}

// One person's downloads list: index.json in Application Support/Downloads/<user ID>/,
// readable by background work while the device is locked and kept out of backups.
public struct DownloadIndexStore: Sendable {
    public static let downloadsFolderPath = "Library/Application Support/Downloads"
    public static let indexFileName = "index.json"
    // iOS spells the container path with or without this prefix.
    static let privatePrefix = "/private"

    public let folder: URL
    public let homeDirectory: URL

    // Nil for a user ID that is not a single safe folder name.
    public init?(
        userID: String,
        homeDirectory: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
    ) {
        guard !userID.isEmpty, userID != ".", userID != "..", !userID.contains("/") else {
            return nil
        }
        self.homeDirectory = homeDirectory
        self.folder = homeDirectory
            .appending(path: Self.downloadsFolderPath, directoryHint: .isDirectory)
            .appending(path: userID, directoryHint: .isDirectory)
    }

    public var indexURL: URL {
        folder.appending(path: Self.indexFileName, directoryHint: .notDirectory)
    }

    public func load() throws -> [DownloadEntry] {
        guard FileManager.default.fileExists(atPath: indexURL.path) else {
            return []
        }
        return try JSONDecoder().decode([DownloadEntry].self, from: Data(contentsOf: indexURL))
    }

    public func save(_ entries: [DownloadEntry]) throws {
        try FileManager.default.createDirectory(
            at: folder,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        var folderURL = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folderURL.setResourceValues(values)

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(entries).write(
            to: indexURL,
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
    }

    // Removes the asset first, then the poster, then the entry, so a failed delete never
    // leaves an asset that no entry points at.
    public func delete(_ entry: DownloadEntry, from entries: [DownloadEntry]) throws -> [DownloadEntry] {
        if let assetURL = assetURL(for: entry) {
            try removeIfPresent(assetURL)
        }
        if let posterURL = posterURL(for: entry) {
            try removeIfPresent(posterURL)
        }
        let remaining = entries.filter { $0.id != entry.id }
        try save(remaining)
        return remaining
    }

    public func assetURL(for entry: DownloadEntry) -> URL? {
        guard !entry.assetPath.isEmpty else { return nil }
        return homeDirectory.appending(path: entry.assetPath)
    }

    public func posterURL(for entry: DownloadEntry) -> URL? {
        guard !entry.posterPath.isEmpty else { return nil }
        return folder.appending(path: entry.posterPath, directoryHint: .notDirectory)
    }

    // The path to save for an asset the download session placed, or nil when it lies
    // outside the home folder. iOS reports the container as /private/var or /var depending
    // on the API, and the asset may not exist yet, so both paths drop the /private prefix.
    public func relativeAssetPath(for assetURL: URL) -> String? {
        let home = Self.canonicalPath(homeDirectory)
        let asset = Self.canonicalPath(assetURL)
        let prefix = home.hasSuffix("/") ? home : home + "/"
        guard asset.hasPrefix(prefix) else { return nil }
        return String(asset.dropFirst(prefix.count))
    }

    private static func canonicalPath(_ url: URL) -> String {
        let path = url.resolvingSymlinksInPath().path
        return path.hasPrefix(privatePrefix + "/") ? String(path.dropFirst(privatePrefix.count)) : path
    }

    private func removeIfPresent(_ url: URL) throws {
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        try FileManager.default.removeItem(at: url)
    }
}
#endif
