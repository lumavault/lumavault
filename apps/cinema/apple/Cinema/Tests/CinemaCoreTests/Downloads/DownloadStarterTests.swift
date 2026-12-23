// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
@testable import CinemaCore
import Connect
import Foundation
import LumaVaultSDK
import SwiftProtobuf
import Testing

@MainActor
@Suite
struct DownloadStarterTests {
    nonisolated static let posterBytes = Data("poster".utf8)
    static let expiresAt = Date(timeIntervalSince1970: 1_600_000)

    static func movieResponse(id: String = "m1") -> Lumavault_Cinema_V1_StartDownloadResponse {
        var response = Lumavault_Cinema_V1_StartDownloadResponse()
        response.master.url = "https://api.example.test/hls/\(id)/master.m3u8?exp=1"
        response.master.expiresAt = Google_Protobuf_Timestamp(date: expiresAt)
        response.mediaFileID = "file-\(id)"
        response.movie.id = id
        response.movie.title = "Dune"
        response.movie.releaseYear = 2021
        response.movie.runtimeMinutes = 155
        response.movie.overview = "Spice."
        response.movie.posterURL = "https://gw.example.test/poster/\(id)?ticket=t"
        var audio = Lumavault_Cinema_V1_AudioTrack()
        audio.id = "a1"
        audio.language = "en"
        audio.label = "English"
        audio.codec = "eac3"
        audio.channels = 6
        audio.isDefault = true
        response.audioTracks = [audio]
        response.originalLanguage = "en"
        return response
    }

    static func starter(
        _ h: DownloadEngineHarness,
        client: FakeDetailsCinemaClient,
        poster: Data? = posterBytes
    ) -> DownloadStarter {
        DownloadStarter(
            client: client,
            engine: h.engine,
            store: h.store,
            capabilities: { Lumavault_Cinema_V1_PlaybackCapabilities() },
            loadArt: { _ in poster }
        )
    }

    @Test func startSavesTheEntryWithDetailsAndPoster() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse()))
        let starter = Self.starter(h, client: client)

        let message = await starter.start(.movie(id: "m1"))

        #expect(message == nil)
        #expect(client.startedDownloads() == [.movie(id: "m1")])
        let saved = try #require(try h.saved().first)
        #expect(saved.target == .movie(id: "m1"))
        #expect(saved.mediaFileID == "file-m1")
        #expect(saved.state == .waiting)
        #expect(saved.sourceURL?.absoluteString == "https://api.example.test/hls/m1/master.m3u8?exp=1")
        #expect(saved.expiresAt == Self.expiresAt)
        #expect(saved.details == OfflineDetails(
            title: .movie(DownloadedMovie(id: "m1", title: "Dune", releaseYear: 2021, runtimeMinutes: 155, overview: "Spice.")),
            audioTracks: [DownloadedAudioTrack(id: "a1", language: "en", label: "English", codec: "eac3", channels: 6, isDefault: true)],
            originalLanguage: "en"
        ))
        let posterURL = try #require(h.store.posterURL(for: saved))
        #expect(try Data(contentsOf: posterURL) == Self.posterBytes)
        #expect(h.wifi.started.map(\.entryID) == ["movie:m1"])
        #expect(starter.entry(for: .movie(id: "m1"))?.state == .waiting)
    }

    @Test func aDownloadAsksFor4KWhateverTheStreamingQuality() async {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse()))
        let starter = DownloadStarter(client: client, engine: h.engine, store: h.store, loadArt: { _ in nil })
        #expect(await starter.start(.movie(id: "m1")) == nil)
        #expect(client.requestedDownloadQualities() == [.qualityTier4K])

        // Nothing waits while the shared setting is changed, so no other test sees it.
        let streaming = QualityCapSetting.shared
        let saved = streaming.cap
        defer { streaming.cap = saved }
        for cap in QualityCap.allCases {
            streaming.cap = cap
            #expect(DownloadStarter.bestQualityCapabilities().maxQuality == .qualityTier4K)
        }
    }

    @Test func anEpisodeSavesItsSeriesAndEpisode() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var response = Self.movieResponse()
        response.clearMovie()
        response.series.id = "s1"
        response.series.title = "Severance"
        response.series.posterURL = "https://gw.example.test/poster/s1?ticket=t"
        response.episode.id = "e1"
        response.episode.seasonNumber = 2
        response.episode.episodeNumber = 3
        response.episode.title = "Who Is Alive?"
        response.episode.runtimeMinutes = 50
        let starter = Self.starter(h, client: FakeDetailsCinemaClient(downloadResponse: .success(response)))

        #expect(await starter.start(.episode(id: "e1")) == nil)

        let saved = try #require(try h.saved().first)
        #expect(saved.details.title == .episode(
            series: DownloadedSeries(id: "s1", title: "Severance"),
            episode: DownloadedEpisode(id: "e1", seasonNumber: 2, episodeNumber: 3, title: "Who Is Alive?", runtimeMinutes: 50, overview: "")
        ))
        #expect(!saved.posterPath.isEmpty)
    }

    @Test func aRefusalShowsItsMessageAndSavesNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = FakeDetailsCinemaClient(
            downloadResponse: .failure(ConnectError(code: .failedPrecondition, message: "no playable variant"))
        )
        let starter = Self.starter(h, client: client)

        #expect(await starter.start(.movie(id: "m1")) == DownloadStarter.refusedMessage)
        #expect(try h.saved().isEmpty)
        #expect(h.wifi.started.isEmpty)
    }

    @Test func aMissingPosterStillStarts() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let starter = Self.starter(
            h,
            client: FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse())),
            poster: nil
        )

        #expect(await starter.start(.movie(id: "m1")) == nil)
        #expect(try h.saved().first?.posterPath == "")
    }

    @Test func downloadAgainReplacesTheStoppedEntryAndKeepsTheNewPoster() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let starter = Self.starter(h, client: FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse())))
        #expect(await starter.start(.movie(id: "m1")) == nil)
        let first = try #require(try h.saved().first)
        h.engine.stop(first.id, reason: .expired)
        h.wifi.deliverCancellations()

        #expect(await starter.start(.movie(id: "m1")) == nil)

        let saved = try h.saved()
        #expect(saved.count == 1)
        #expect(saved[0].state == .waiting)
        #expect(saved[0].posterPath != first.posterPath)
        let posterURL = try #require(h.store.posterURL(for: saved[0]))
        #expect(FileManager.default.fileExists(atPath: posterURL.path))
        let oldPosterURL = try #require(h.store.posterURL(for: first))
        #expect(!FileManager.default.fileExists(atPath: oldPosterURL.path))
    }

    @Test func aSignOutDuringTheStartDropsIt() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let engine = h.engine!
        let store = h.store
        // The owner's delete routine reopens the folder while the poster loads.
        let starter = DownloadStarter(
            client: FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse())),
            engine: engine,
            store: store,
            capabilities: { Lumavault_Cinema_V1_PlaybackCapabilities() },
            loadArt: { _ in
                await engine.open(store)
                return Self.posterBytes
            }
        )

        #expect(await starter.start(.movie(id: "m1")) == nil)
        #expect(engine.entries.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: store.folder.path))
        #expect(h.wifi.started.isEmpty)
    }

    @Test func signingOutDuringAFirstDownloadDropsIt() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let engine = h.engine!
        let owner = DownloadOwner(engine: engine, homeDirectory: h.home)
        let starter = DownloadStarter(
            client: FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse())),
            engine: engine,
            store: h.store,
            capabilities: { Lumavault_Cinema_V1_PlaybackCapabilities() },
            loadArt: { _ in
                await owner.signOut(isSignedIn: true, client: nil)
                return Self.posterBytes
            }
        )

        #expect(await starter.start(.movie(id: "m1")) == nil)
        #expect(engine.entries.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
        #expect(h.wifi.started.isEmpty)
    }

    @Test func theEngineRefusesAStartBegunBeforeTheFolderWasReopened() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        let before = h.engine.openCount
        h.engine.open(h.store)

        await #expect(throws: DownloadEngineError.folderReopened) {
            try await h.engine.start(DownloadEngineHarness.movie("m1"), ifOpenCount: before)
        }
        #expect(h.engine.entries.isEmpty)
        #expect(h.wifi.started.isEmpty)
    }

    @Test func aTitleAlreadyDownloadingIsNotStartedAgain() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse()))
        let starter = Self.starter(h, client: client)
        #expect(await starter.start(.movie(id: "m1")) == nil)

        // As from the same title open in another tab.
        #expect(await Self.starter(h, client: client).start(.movie(id: "m1")) == nil)

        #expect(client.startedDownloads().count == 1)
        #expect(h.wifi.started.count == 1)
    }

    @Test func anUnreadableIndexStartsNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try FileManager.default.createDirectory(at: h.store.folder, withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: h.store.indexURL)
        let client = FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse()))
        let starter = Self.starter(h, client: client)
        await starter.activate()

        #expect(starter.isIndexUnreadable)
        #expect(await starter.start(.movie(id: "m1")) == DownloadStarter.failedMessage)
        #expect(client.startedDownloads().isEmpty)
    }

    @Test func pauseResumeAndDeleteReachTheEngine() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let starter = Self.starter(h, client: FakeDetailsCinemaClient(downloadResponse: .success(Self.movieResponse())))
        let target = PlaybackTarget.movie(id: "m1")
        #expect(await starter.start(target) == nil)

        starter.pause(target)
        #expect(starter.entry(for: target)?.state == .paused)
        h.wifi.deliverCancellations()

        await starter.resume(target)
        #expect(starter.entry(for: target)?.state == .waiting)

        #expect(await starter.delete(target) == nil)
        #expect(starter.entry(for: target) == nil)
        #expect(try h.saved().isEmpty)
    }
}
#endif
