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

// Why a download stopped for good. Resume can't continue any of them.
public enum DownloadStopReason: String, Codable, Sendable, CaseIterable {
    case fullDisk
    case expired
    case missingObject
    case fileChanged
    case removedFromDevice
    // It finished, but iOS never named a place for it that the app recognises.
    case notSaved

    public var message: String {
        switch self {
        case .fullDisk: return "Not enough space on this device."
        case .expired: return "This download expired. Download it again."
        case .missingObject: return "This title is no longer in the library."
        case .fileChanged: return "This title was updated. Download it again."
        case .removedFromDevice: return "Removed from this device. Download it again."
        case .notSaved: return "This download couldn't be saved. Download it again."
        }
    }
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
    // The title's main audio when the download started, empty when nobody had chosen one. Nil in
    // an index saved before downloads kept it.
    public var mainAudioLanguage: String?
    public var originalLanguage: String

    public init(
        title: DownloadedTitle,
        audioTracks: [DownloadedAudioTrack],
        mainAudioLanguage: String?,
        originalLanguage: String
    ) {
        self.title = title
        self.audioTracks = audioTracks
        self.mainAudioLanguage = mainAudioLanguage
        self.originalLanguage = originalLanguage
    }
}

// Saved with each download by its raw value, such as 720p.
extension QualityCap: Codable {}

public struct DownloadEntry: Codable, Equatable, Identifiable, Sendable {
    public var target: PlaybackTarget
    public var mediaFileID: String
    // What StartDownload was asked for, so Download again asks for the same.
    public var quality: QualityCap
    public var state: DownloadState
    // Set only while the state is stopped.
    public var stopReason: DownloadStopReason?
    // The download master playlist from StartDownload, and when its links stop working.
    public var sourceURL: URL?
    public var expiresAt: Date?
    // Share of the asset fetched so far, from 0 to 1.
    public var progress: Double
    public var bytesDownloaded: Int64
    // Relative to the home folder, because the app container path changes across updates
    // and restores. Empty while the location is unknown: before the download session names the
    // asset, or when it names a place outside the home folder.
    public var assetPath: String
    // Relative to the person's downloads folder. Empty when no poster was saved.
    public var posterPath: String
    public var details: OfflineDetails

    public var id: String { target.id }

    public init(
        target: PlaybackTarget,
        mediaFileID: String,
        quality: QualityCap,
        state: DownloadState,
        stopReason: DownloadStopReason? = nil,
        sourceURL: URL? = nil,
        expiresAt: Date? = nil,
        progress: Double = 0,
        bytesDownloaded: Int64 = 0,
        assetPath: String = "",
        posterPath: String = "",
        details: OfflineDetails
    ) {
        self.target = target
        self.mediaFileID = mediaFileID
        self.quality = quality
        self.state = state
        self.stopReason = stopReason
        self.sourceURL = sourceURL
        self.expiresAt = expiresAt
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
    // From iOS 27, download locations start with this, before any /private.
    static let nofollowPrefix = "/.nofollow"
    // Where AVAssetDownloadURLSession puts downloaded assets, under Library.
    static let systemAssetFolderPrefix = "com.apple.UserManagedAssets"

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

    // User IDs that have a downloads folder on this device. Normally at most one.
    public static func userIDs(
        homeDirectory: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
    ) -> [String] {
        let root = homeDirectory.appending(path: downloadsFolderPath, directoryHint: .isDirectory)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
        return names.filter { name in
            var isDirectory: ObjCBool = false
            let path = root.appending(path: name, directoryHint: .isDirectory).path
            return FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory) && isDirectory.boolValue
        }.sorted()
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
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try write(encoder.encode(entries), to: indexURL)
    }

    // Saves a poster beside the index and returns its path for the entry. Each poster gets a
    // fresh name, because starting a title over deletes the old entry's poster after the new
    // one is written.
    public func savePoster(_ data: Data) throws -> String {
        let name = "poster-\(UUID().uuidString)"
        try write(data, to: folder.appending(path: name, directoryHint: .notDirectory))
        return name
    }

    func write(_ data: Data, to url: URL) throws {
        try FileManager.default.createDirectory(
            at: folder,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        var folderURL = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folderURL.setResourceValues(values)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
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
    // outside the home folder. iOS spells the container as /var, /private/var or either behind
    // /.nofollow, depending on the API and version, and the asset may not exist yet, so both
    // paths drop those prefixes.
    public func relativeAssetPath(for assetURL: URL) -> String? {
        let home = Self.canonicalPath(homeDirectory)
        let asset = Self.canonicalPath(assetURL)
        let prefix = home.hasSuffix("/") ? home : home + "/"
        guard asset.hasPrefix(prefix) else { return nil }
        return String(asset.dropFirst(prefix.count))
    }

    // Asset paths every person folder on the device lists, or nil when an index can't be read or
    // a download has no known location, so the sweep never deletes assets it can't account for.
    static func listedAssetPaths(homeDirectory: URL, userIDs: [String]) -> Set<String>? {
        var listed = Set<String>()
        for userID in userIDs {
            guard let store = DownloadIndexStore(userID: userID, homeDirectory: homeDirectory),
                  let entries = try? store.load(),
                  !entries.contains(where: \.assetPath.isEmpty) else { return nil }
            listed.formUnion(entries.map(\.assetPath))
        }
        return listed
    }

    // Deletes downloaded assets in the system's asset folders that no index lists. Returns
    // the deleted paths, relative to the home folder.
    @discardableResult
    public static func sweepUnlistedAssets(homeDirectory: URL, listed: Set<String>) -> [String] {
        let fileManager = FileManager.default
        let library = homeDirectory.appending(path: "Library", directoryHint: .isDirectory)
        let folders = (try? fileManager.contentsOfDirectory(atPath: library.path)) ?? []
        var removed: [String] = []
        for folder in folders where folder.hasPrefix(Self.systemAssetFolderPrefix) {
            let folderURL = library.appending(path: folder, directoryHint: .isDirectory)
            for item in (try? fileManager.contentsOfDirectory(atPath: folderURL.path)) ?? [] {
                let relative = "Library/\(folder)/\(item)"
                guard !listed.contains(relative) else { continue }
                if (try? fileManager.removeItem(at: folderURL.appending(path: item))) != nil {
                    removed.append(relative)
                }
            }
        }
        return removed.sorted()
    }

    private static func canonicalPath(_ url: URL) -> String {
        // Dropped first, because no symlink behind it would resolve.
        let plain = dropPrefix(nofollowPrefix, from: url.path)
        return dropPrefix(privatePrefix, from: URL(fileURLWithPath: plain).resolvingSymlinksInPath().path)
    }

    private static func dropPrefix(_ prefix: String, from path: String) -> String {
        path.hasPrefix(prefix + "/") ? String(path.dropFirst(prefix.count)) : path
    }

    private func removeIfPresent(_ url: URL) throws {
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        try FileManager.default.removeItem(at: url)
    }
}
#endif
