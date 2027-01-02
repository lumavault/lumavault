// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import CinemaCore
import Foundation
import Testing

@Suite
struct DownloadIndexTests {
    private static func makeHome() -> URL {
        FileManager.default.temporaryDirectory
            .appending(path: "lumavault-downloads-test-\(UUID().uuidString)", directoryHint: .isDirectory)
    }

    private static func episodeEntry(assetPath: String = "", posterPath: String = "") -> DownloadEntry {
        DownloadEntry(
            target: .episode(id: "ep-1"),
            mediaFileID: "file-1",
            quality: .p1080,
            state: .paused,
            progress: 0.5,
            bytesDownloaded: 1_000,
            assetPath: assetPath,
            posterPath: posterPath,
            details: OfflineDetails(
                title: .episode(
                    series: DownloadedSeries(id: "series-1", title: "Show"),
                    episode: DownloadedEpisode(
                        id: "ep-1",
                        seasonNumber: 1,
                        episodeNumber: 2,
                        title: "Pilot",
                        runtimeMinutes: 45,
                        overview: "First."
                    )
                ),
                audioTracks: [
                    DownloadedAudioTrack(id: "a1", language: "ja", label: "Japanese", codec: "eac3", channels: 6, isDefault: true),
                ],
                mainAudioLanguage: "en",
                originalLanguage: "ja"
            )
        )
    }

    // An engine with no download sessions, so nothing starts.
    @MainActor
    private static func engine(_ home: URL) -> DownloadEngine {
        DownloadEngine(sessions: [], homeDirectory: home)
    }

    private static func movieEntry() -> DownloadEntry {
        DownloadEntry(
            target: .movie(id: "movie-1"),
            mediaFileID: "file-2",
            quality: .p1080,
            state: .downloaded,
            progress: 1,
            bytesDownloaded: 2_000,
            details: OfflineDetails(
                title: .movie(DownloadedMovie(id: "movie-1", title: "Film", releaseYear: 2020, runtimeMinutes: 100, overview: "")),
                audioTracks: [],
                mainAudioLanguage: "",
                originalLanguage: "en"
            )
        )
    }

    @Test func savesAndReloadsEntriesInThePersonsFolder() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: home))

        #expect(try store.load().isEmpty)
        let entries = [Self.episodeEntry(), Self.movieEntry()]
        try store.save(entries)

        #expect(store.indexURL.path.hasSuffix("Library/Application Support/Downloads/user-1/index.json"))
        let reloaded = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: home)).load()
        #expect(reloaded == entries)
        #expect(try DownloadIndexStore(userID: "user-2", homeDirectory: home)?.load().isEmpty == true)
    }

    // An index as the app wrote it before downloads kept the main audio.
    @MainActor
    @Test func loadsAndPlaysDownloadsSavedWithoutAMainAudio() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: home))
        let asset = home.appending(path: "Library/Assets/rrr.movpkg")
        try FileManager.default.createDirectory(at: asset, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: store.folder, withIntermediateDirectories: true)
        try Data(Self.indexWithoutMainAudio.utf8).write(to: store.indexURL)

        let entry = try #require(try store.load().first)
        #expect(entry.details.mainAudioLanguage == nil)
        #expect(entry.details.originalLanguage == "te")

        let item = try #require(DownloadPlaybackSource(store: store, engine: nil).item(for: .movie(id: "rrr")))
        #expect(item.mainAudioLanguage == "")
        #expect(item.originalLanguage == "te")
        #expect(item.audioTracks.map(\.language) == ["hi", "te"])

        // Saving the list again, as any other download does, keeps it readable.
        try store.save([entry])
        #expect(try store.load() == [entry])
    }

    private static let indexWithoutMainAudio = """
        [
          {
            "assetPath" : "Library/Assets/rrr.movpkg",
            "bytesDownloaded" : 2000,
            "details" : {
              "audioTracks" : [
                { "channels" : 6, "codec" : "eac3", "id" : "a1", "isDefault" : true, "label" : "Hindi", "language" : "hi" },
                { "channels" : 2, "codec" : "aac", "id" : "a2", "isDefault" : false, "label" : "Telugu", "language" : "te" }
              ],
              "originalLanguage" : "te",
              "title" : {
                "movie" : {
                  "_0" : { "id" : "rrr", "overview" : "", "releaseYear" : 2022, "runtimeMinutes" : 182, "title" : "RRR" }
                }
              }
            },
            "mediaFileID" : "file-1",
            "posterPath" : "",
            "progress" : 1,
            "quality" : "1080p",
            "state" : "downloaded",
            "target" : { "movie" : { "id" : "rrr" } }
          }
        ]
        """

    @Test func keepsThePersonsFolderOutOfBackups() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: home))
        try store.save([Self.movieEntry()])

        let values = try store.folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
        #expect(values.isExcludedFromBackup == true)
    }

    @Test func rejectsUserIDsThatAreNotOneFolderName() {
        let home = Self.makeHome()
        #expect(DownloadIndexStore(userID: "", homeDirectory: home) == nil)
        #expect(DownloadIndexStore(userID: "..", homeDirectory: home) == nil)
        #expect(DownloadIndexStore(userID: "a/b", homeDirectory: home) == nil)
    }

    @Test func storesAssetLocationsRelativeToTheHomeFolder() throws {
        let oldHome = Self.makeHome()
        let newHome = Self.makeHome()
        defer {
            try? FileManager.default.removeItem(at: oldHome)
            try? FileManager.default.removeItem(at: newHome)
        }
        let oldStore = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: oldHome))
        let asset = oldHome.appending(path: "Library/com.apple.UserManagedAssets.X/Show_ABC.movpkg")
        let relative = try #require(oldStore.relativeAssetPath(for: asset))
        #expect(relative == "Library/com.apple.UserManagedAssets.X/Show_ABC.movpkg")
        #expect(oldStore.relativeAssetPath(for: URL(fileURLWithPath: "/elsewhere/a.movpkg")) == nil)

        try oldStore.save([Self.episodeEntry(assetPath: relative)])
        // An app update or restore moves the container; the saved path follows the new home.
        try FileManager.default.createDirectory(at: newHome.appending(path: "Library"), withIntermediateDirectories: true)
        try FileManager.default.moveItem(
            at: oldHome.appending(path: "Library/Application Support"),
            to: newHome.appending(path: "Library/Application Support")
        )
        let newStore = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: newHome))
        let entry = try #require(try newStore.load().first)
        #expect(entry.assetPath == relative)
        #expect(newStore.assetURL(for: entry)?.path == newHome.appending(path: relative).path)
    }

    @Test func deleteRemovesTheAssetPosterAndEntry() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: home))

        let assetPath = "Library/Assets/ep-1.movpkg"
        let assetURL = home.appending(path: assetPath)
        try FileManager.default.createDirectory(at: assetURL, withIntermediateDirectories: true)
        try Data("segment".utf8).write(to: assetURL.appending(path: "0.ts"))
        try FileManager.default.createDirectory(at: store.folder, withIntermediateDirectories: true)
        try Data("poster".utf8).write(to: store.folder.appending(path: "ep-1.jpg"))

        let episode = Self.episodeEntry(assetPath: assetPath, posterPath: "ep-1.jpg")
        let movie = Self.movieEntry()
        try store.save([episode, movie])

        let remaining = try store.delete(episode, from: [episode, movie])
        #expect(remaining == [movie])
        #expect(try store.load() == [movie])
        #expect(!FileManager.default.fileExists(atPath: assetURL.path))
        #expect(!FileManager.default.fileExists(atPath: store.folder.appending(path: "ep-1.jpg").path))

        // An entry whose files are already gone still deletes.
        #expect(try store.delete(movie, from: remaining).isEmpty)
    }

    @MainActor
    @Test func viewModelTotalsBytesAndDeletes() async throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: home))
        try store.save([Self.episodeEntry(), Self.movieEntry()])

        let model = DownloadsViewModel(engine: Self.engine(home), store: store, freeSpace: { 5_000 })
        await model.loadIfNeeded()
        #expect(model.entries.count == 2)
        #expect(model.totalBytes == 3_000)
        #expect(model.freeBytes == 5_000)

        await model.delete(model.entries[0])
        #expect(model.entries.map(\.id) == ["movie:movie-1"])
        #expect(model.totalBytes == 2_000)
        #expect(try store.load().map(\.id) == ["movie:movie-1"])
    }

    @MainActor
    @Test func unreadableIndexIsNeverSavedOver() async throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: home))
        try FileManager.default.createDirectory(at: store.folder, withIntermediateDirectories: true)
        let garbage = Data("not json".utf8)
        try garbage.write(to: store.indexURL)

        let model = DownloadsViewModel(engine: Self.engine(home), store: store, freeSpace: { nil })
        await model.loadIfNeeded()
        #expect(model.isIndexUnreadable)
        #expect(model.entries.isEmpty)
        #expect(try Data(contentsOf: store.indexURL) == garbage)
    }

    @Test func relativeAssetPathResolvesSymlinkedHomes() throws {
        let real = Self.makeHome()
        let link = Self.makeHome()
        defer {
            try? FileManager.default.removeItem(at: link)
            try? FileManager.default.removeItem(at: real)
        }
        try FileManager.default.createDirectory(at: real.appending(path: "Library"), withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: real)

        // The session names the asset through the real path while the home is the link.
        let store = try #require(DownloadIndexStore(userID: "user-1", homeDirectory: link))
        let asset = real.appending(path: "Library/a.movpkg")
        #expect(store.relativeAssetPath(for: asset) == "Library/a.movpkg")
    }

    @Test func relativeAssetPathMatchesPrivateVarForAssetsNotYetWritten() throws {
        // The session names the asset before it exists, spelled with or without /private.
        let store = try #require(DownloadIndexStore(userID: "u", homeDirectory: URL(fileURLWithPath: "/var/mobile/Containers/Data/Application/APP")))
        let asset = URL(fileURLWithPath: "/private/var/mobile/Containers/Data/Application/APP/Library/X/a.movpkg")
        #expect(store.relativeAssetPath(for: asset) == "Library/X/a.movpkg")

        let privateHome = try #require(DownloadIndexStore(userID: "u", homeDirectory: URL(fileURLWithPath: "/private/var/mobile/Containers/Data/Application/APP")))
        let plainAsset = URL(fileURLWithPath: "/var/mobile/Containers/Data/Application/APP/Library/X/a.movpkg")
        #expect(privateHome.relativeAssetPath(for: plainAsset) == "Library/X/a.movpkg")
    }

    // iOS 27 puts /.nofollow in front of the location. The name on disk holds a literal %20.
    @Test(arguments: ["", "/private", "/.nofollow", "/.nofollow/private"], ["", "/private"])
    func relativeAssetPathAcceptsEverySpellingOfTheHomeFolder(assetPrefix: String, homePrefix: String) throws {
        let home = "/var/mobile/Containers/Data/Application/APP"
        let store = try #require(DownloadIndexStore(userID: "u", homeDirectory: URL(fileURLWithPath: homePrefix + home)))
        let saved = "Library/com.apple.UserManagedAssets.X/My%20Film_ABC.movpkg"
        #expect(store.relativeAssetPath(for: URL(fileURLWithPath: "\(assetPrefix)\(home)/\(saved)")) == saved)

        for outside in ["/var/mobile/Containers/Data/Application/OTHER/a.movpkg", "\(home)2/a.movpkg", "\(home)/../OTHER/a.movpkg"] {
            #expect(store.relativeAssetPath(for: URL(fileURLWithPath: assetPrefix + outside)) == nil)
        }
    }

    @Test func relativeAssetPathResolvesSymlinksBehindTheNofollowPrefix() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let saved = "Library/com.apple.UserManagedAssets.X/a.movpkg"
        try FileManager.default.createDirectory(at: home.appending(path: saved), withIntermediateDirectories: true)
        let store = try #require(DownloadIndexStore(userID: "u", homeDirectory: home))
        // The temporary folder sits behind the /var symlink, which the session's spelling skips.
        let asset = URL(fileURLWithPath: "/.nofollow/private\(home.path)/\(saved)")
        #expect(FileManager.default.fileExists(atPath: asset.path))
        #expect(store.relativeAssetPath(for: asset) == saved)
    }
}
#endif
