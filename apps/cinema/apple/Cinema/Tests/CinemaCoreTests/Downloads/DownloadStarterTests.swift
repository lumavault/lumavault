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
        response.mainAudioLanguage = "hi"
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
            mainAudioLanguage: "hi",
            originalLanguage: "en"
        ))
        let posterURL = try #require(h.store.posterURL(for: saved))
        #expect(try Data(contentsOf: posterURL) == Self.posterBytes)
        #expect(h.wifi.started.map(\.entryID) == ["movie:m1"])
        #expect(starter.entry(for: .movie(id: "m1"))?.state == .waiting)
    }

    static func asking(_ response: Lumavault_Cinema_V1_StartDownloadResponse = movieResponse()) -> FakeDetailsCinemaClient {
        FakeDetailsCinemaClient(
            optionsResponse: .success(FakeDetailsCinemaClient.downloadOptions([.qualityTier4K, .qualityTier1080P, .qualityTier720P])),
            downloadResponse: .success(response)
        )
    }

    @Test func oneQualityStartsWithoutAsking() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = FakeDetailsCinemaClient(
            optionsResponse: .success(FakeDetailsCinemaClient.downloadOptions([.qualityTier720P])),
            downloadResponse: .success(Self.movieResponse())
        )
        // The device's own capabilities, as in the app.
        let starter = DownloadStarter(client: client, engine: h.engine, store: h.store, loadArt: { _ in nil })

        #expect(await starter.start(.movie(id: "m1")) == nil)

        #expect(starter.question == nil)
        #expect(client.requestedDownloadQualities() == [.qualityTier720P])
        #expect(try h.saved().map(\.quality) == [.p720])
        #expect(!starter.isStarting(.movie(id: "m1")))
    }

    @Test func severalQualitiesAskAndTheChosenOneStarts() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = Self.asking()
        let starter = Self.starter(h, client: client)
        let target = PlaybackTarget.movie(id: "m1")

        #expect(await starter.start(target) == nil)

        let question = try #require(starter.question)
        #expect(question.target == target)
        #expect(question.choices.map(\.quality) == [.uhd, .p1080, .p720])
        #expect(question.choices.map(\.sizeBytes) == [1_000_000, 1_000_000, 1_000_000])
        #expect(client.startedDownloads().isEmpty)
        // A second tap while it is open asks nothing more.
        #expect(starter.isStarting(target))
        #expect(await starter.start(target) == nil)
        #expect(client.requestedOptions().count == 1)

        #expect(await starter.answer(question, with: .p720) == nil)
        #expect(await starter.answer(question, with: .uhd) == nil)

        #expect(starter.question == nil)
        #expect(!starter.isStarting(target))
        #expect(client.requestedDownloadQualities() == [.qualityTier720P])
        #expect(try h.saved().map(\.quality) == [.p720])
    }

    @Test func closingTheQuestionStartsNothingAndTheNextTapAsksAgain() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = Self.asking()
        let starter = Self.starter(h, client: client)
        #expect(await starter.start(.movie(id: "m1")) == nil)

        starter.cancel(try #require(starter.question))

        #expect(starter.question == nil)
        #expect(!starter.isStarting(.movie(id: "m1")))
        #expect(client.startedDownloads().isEmpty)
        #expect(await starter.start(.movie(id: "m1")) == nil)
        #expect(starter.question != nil)
    }

    @Test func twoTitlesTappedInARowAreAskedAboutInTurn() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let starter = Self.starter(h, client: Self.asking())
        #expect(await starter.start(.movie(id: "m1")) == nil)
        #expect(await starter.start(.movie(id: "m2")) == nil)

        let first = try #require(starter.question)
        #expect(first.target == .movie(id: "m1"))
        starter.cancel(first)
        #expect(starter.question?.target == .movie(id: "m2"))
        #expect(starter.isStarting(.movie(id: "m2")))
    }

    @Test(arguments: [true, false])
    func onlyAnHDRScreenShowsTheHDRLabel(hdrScreen: Bool) async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let options = FakeDetailsCinemaClient.downloadOptions([.qualityTier4K, .qualityTier1080P], hdr: true)
        let starter = DownloadStarter(
            client: FakeDetailsCinemaClient(optionsResponse: .success(options)),
            engine: h.engine,
            store: h.store,
            capabilities: {
                var capabilities = Lumavault_Cinema_V1_PlaybackCapabilities()
                capabilities.hdr = hdrScreen
                return capabilities
            },
            loadArt: { _ in nil }
        )
        #expect(await starter.start(.movie(id: "m1")) == nil)
        #expect(starter.question?.choices.map(\.showsHDR) == [hdrScreen, hdrScreen])
    }

    @Test func aFailureToListQualitiesShowsTheSameMessages() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let target = PlaybackTarget.movie(id: "m1")
        let refusing = Self.starter(h, client: FakeDetailsCinemaClient(
            optionsResponse: .failure(ConnectError(code: .failedPrecondition, message: "no playable variant"))
        ))
        #expect(await refusing.start(target) == DownloadStarter.refusedMessage)
        #expect(!refusing.isStarting(target))

        let empty = Self.starter(h, client: FakeDetailsCinemaClient(
            optionsResponse: .success(FakeDetailsCinemaClient.downloadOptions([]))
        ))
        #expect(await empty.start(target) == DownloadStarter.failedMessage)
        #expect(try h.saved().isEmpty)
    }

    @Test func aSignOutWhileTheQualitiesLoadAsksNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        let client = Self.asking()
        client.beforeOptionsReturn = { await owner.signOut(isSignedIn: true, client: nil) }
        let starter = Self.starter(h, client: client)

        #expect(await starter.start(.movie(id: "m1")) == nil)

        #expect(starter.question == nil)
        #expect(!starter.isStarting(.movie(id: "m1")))
        #expect(client.startedDownloads().isEmpty)
    }

    @Test func aTitleStartedElsewhereWhileTheQualitiesLoadAsksNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = Self.asking()
        client.beforeOptionsReturn = { try? await h.engine.start(DownloadEngineHarness.movie("m1")) }
        let starter = Self.starter(h, client: client)

        #expect(await starter.start(.movie(id: "m1")) == nil)

        #expect(starter.question == nil)
        #expect(!starter.isStarting(.movie(id: "m1")))
        #expect(try h.saved().count == 1)
    }

    @Test func aSignOutWhileTheQuestionIsOpenDropsTheAnswer() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = Self.asking()
        let starter = Self.starter(h, client: client)
        #expect(await starter.start(.movie(id: "m1")) == nil)
        let question = try #require(starter.question)

        await DownloadOwner(engine: h.engine, homeDirectory: h.home).signOut(isSignedIn: true, client: nil)

        #expect(await starter.answer(question, with: .p720) == nil)
        #expect(client.startedDownloads().isEmpty)
        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
    }

    @Test func aTitleStartedElsewhereWhileTheQuestionIsOpenIsNotStartedAgain() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let client = Self.asking()
        let starter = Self.starter(h, client: client)
        #expect(await starter.start(.movie(id: "m1")) == nil)
        try await h.engine.start(DownloadEngineHarness.movie("m1"))

        #expect(await starter.answer(try #require(starter.question), with: .p720) == nil)

        #expect(client.startedDownloads().isEmpty)
        #expect(try h.saved().count == 1)
    }

    // The Downloads tab calls start with no season, as here.
    @Test func downloadAgainSendsTheSavedQualityWithoutAsking() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var stopped = DownloadEngineHarness.movie("m1")
        stopped.quality = .p720
        stopped.state = .stopped
        stopped.stopReason = .expired
        try h.store.save([stopped])
        let client = Self.asking()
        let starter = Self.starter(h, client: client)

        #expect(await starter.start(.movie(id: "m1")) == nil)

        #expect(starter.question == nil)
        #expect(client.requestedOptions().isEmpty)
        #expect(client.requestedDownloadQualities() == [.qualityTier720P])
        let saved = try #require(try h.saved().first)
        #expect(saved.quality == .p720)
        #expect(saved.state == .waiting)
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
        #expect(saved.details.mainAudioLanguage == "hi")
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
