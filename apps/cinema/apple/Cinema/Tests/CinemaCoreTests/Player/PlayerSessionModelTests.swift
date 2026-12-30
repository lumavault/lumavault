import CinemaCore
import Connect
import Foundation
import LumaVaultSDK
import SwiftProtobuf
import Testing

@Suite
struct PlayerSessionModelTests {
    @Test func capabilitiesIncludeExpectedAppleCodecsAndOptionalAV1() {
        let withoutAV1 = ApplePlaybackCapabilities.current(hardwareAV1Supported: false)
        #expect(withoutAV1.videoCodecs == ["h264", "hevc"])
        #expect(withoutAV1.audioCodecs == ["aac", "ac3", "eac3", "flac"])
        #expect(withoutAV1.containers == ["hls"])
        #expect(withoutAV1.maxHeight == 0)

        let withAV1 = ApplePlaybackCapabilities.current(hardwareAV1Supported: true)
        #expect(withAV1.videoCodecs == ["h264", "hevc", "av1"])
    }

    @Test func capabilitiesFollowTheScreenForHDRAndAlwaysIncludeDolbyVision() {
        for hdrScreen in [true, false] {
            let capabilities = ApplePlaybackCapabilities.current(hdrScreen: hdrScreen)
            #expect(capabilities.hdr == hdrScreen)
            #expect(capabilities.dolbyVision)
            #expect(capabilities.maxQuality == .unspecified)
        }
    }

    @Test @MainActor func gatesSeekOnReadyToPlayAndReportsProgressSafely() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 1_000))
        let client = FakePlayerCinemaClient()
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/m1?token=t1",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 45_000,
                durationMs: 300_000,
                movieTitle: "Arrival"
            )
        )

        let model = CinemaPlayerSessionModel(
            target: .movie(id: "m-1"),
            client: client,
            clock: { clock.now }
        )
        await model.load()
        #expect(!model.hasNextEpisode)

        // Progress ticks before .readyToPlay + seek completion must never overwrite saved progress.
        await model.handleTimeTick(positionMs: 0, durationMs: 300_000, isPlaying: true)
        await model.handlePause()
        #expect(client.progressReports().isEmpty)

        // Initial seek target is returned once .readyToPlay fires.
        #expect(model.prepareInitialSeekOnReady(durationMs: 300_000) == 45_000)
        model.markReadyAfterSeek(positionMs: 45_000, durationMs: 300_000)

        // Before 10s elapsed, periodic tick does not report yet.
        clock.advance(by: 5)
        await model.handleTimeTick(positionMs: 50_000, durationMs: 300_000, isPlaying: true)
        #expect(client.progressReports().isEmpty)

        // At 10s elapsed, periodic tick reports progress.
        clock.advance(by: 5)
        await model.handleTimeTick(positionMs: 55_000, durationMs: 300_000, isPlaying: true)
        #expect(client.progressReports() == [RecordedProgress(target: .movie(id: "m-1"), positionMs: 55_000, durationMs: 300_000)])

        // Pause and dismiss flush latest progress cleanly.
        await model.handleTimeTick(positionMs: 60_000, durationMs: 300_000, isPlaying: false)
        await model.handlePause()
        #expect(client.progressReports().last == RecordedProgress(target: .movie(id: "m-1"), positionMs: 60_000, durationMs: 300_000))
    }

    @Test @MainActor func startingFromTheBeginningKeepsTheSavedPointUntilPlaybackMoves() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 1_000))
        let client = FakePlayerCinemaClient()
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/m1?token=t1",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 45_000,
                durationMs: 300_000,
                movieTitle: "Arrival"
            )
        )

        let model = CinemaPlayerSessionModel(
            target: .movie(id: "m-1"),
            client: client,
            startFromBeginning: true,
            clock: { clock.now }
        )
        await model.load()
        #expect(model.prepareInitialSeekOnReady(durationMs: 300_000) == 0)
        model.markReadyAfterSeek(positionMs: 0, durationMs: 300_000)

        // Closing the player before anything plays leaves the saved 45 seconds alone.
        await model.handleTimeTick(positionMs: 0, durationMs: 300_000, isPlaying: false)
        await model.handlePause()
        #expect(client.progressReports().isEmpty)

        // Once playback moves, progress saves as usual.
        await model.handleTimeTick(positionMs: 2_000, durationMs: 300_000, isPlaying: true)
        await model.handlePause()
        #expect(client.progressReports().last == RecordedProgress(target: .movie(id: "m-1"), positionMs: 2_000, durationMs: 300_000))
    }

    @Test @MainActor func retryingAFailedStartFromTheBeginningStillStartsAtZero() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 1_000))
        let client = FakePlayerCinemaClient()
        client.enqueueError(ConnectError(code: .unavailable, message: "server is down"))
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/m1?token=t1",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 45_000,
                durationMs: 300_000,
                movieTitle: "Arrival"
            )
        )

        let model = CinemaPlayerSessionModel(
            target: .movie(id: "m-1"),
            client: client,
            startFromBeginning: true,
            clock: { clock.now }
        )
        await model.load()
        await model.retry()

        #expect(model.prepareInitialSeekOnReady(durationMs: 300_000) == 0)
    }

    @Test @MainActor func refreshesExpiredStreamLinkAndPreservesPosition() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 10_000))
        let client = FakePlayerCinemaClient()
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/m1?token=expired-1",
                expiresAt: clock.now.addingTimeInterval(60),
                resumePositionMs: 12_000,
                durationMs: 600_000,
                movieTitle: "Dune"
            )
        )
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/m1?token=fresh-2",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Dune"
            )
        )

        let model = CinemaPlayerSessionModel(
            target: .movie(id: "m-1"),
            client: client,
            clock: { clock.now }
        )
        await model.load()
        model.markReadyAfterSeek(positionMs: 12_000, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 180_000, durationMs: 600_000, isPlaying: true)

        // Advance clock past expires_at and simulate AVPlayer failure (HTTP 401).
        clock.advance(by: 120)
        await model.handlePlaybackFailure(isUnsupportedDecode: false)

        guard case .ready(let refreshed) = model.state else {
            Issue.record("Expected refreshed playback state")
            return
        }
        #expect(refreshed.url.absoluteString == "https://storage.example.com/v1/stream/m1?token=fresh-2")
        #expect(model.isItemReady == false)
        #expect(model.prepareInitialSeekOnReady(durationMs: 600_000) == 180_000)
    }

    @Test @MainActor func nextEpisodePromptFlushesEndingEpisodeBeforeSwappingTarget() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 20_000))
        let client = FakePlayerCinemaClient()

        var nextEp = Lumavault_Cinema_V1_Episode()
        nextEp.id = "ep-2"
        nextEp.seasonNumber = 1
        nextEp.episodeNumber = 2
        nextEp.title = "Episode Two"

        var ep1Response = makePlaybackResponse(
            url: "https://storage.example.com/v1/stream/ep1?token=t1",
            expiresAt: clock.now.addingTimeInterval(3600),
            resumePositionMs: 0,
            durationMs: 100_000,
            movieTitle: nil
        )
        ep1Response.series.title = "Severance"
        ep1Response.episode.id = "ep-1"
        ep1Response.episode.seasonNumber = 1
        ep1Response.episode.episodeNumber = 1
        ep1Response.episode.title = "Good News About Hell"
        ep1Response.nextEpisode = nextEp

        var ep2Response = makePlaybackResponse(
            url: "https://storage.example.com/v1/stream/ep2?token=t2",
            expiresAt: clock.now.addingTimeInterval(3600),
            resumePositionMs: 0,
            durationMs: 120_000,
            movieTitle: nil
        )
        ep2Response.series.title = "Severance"
        ep2Response.episode = nextEp

        client.enqueuePlayback(ep1Response)
        client.enqueuePlayback(ep2Response)

        let model = CinemaPlayerSessionModel(
            target: .episode(id: "ep-1"),
            client: client,
            clock: { clock.now }
        )
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 100_000)
        #expect(model.hasNextEpisode)

        // Inside final 30 seconds shows Next Episode prompt at 10s countdown.
        await model.handleTimeTick(positionMs: 75_000, durationMs: 100_000, isPlaying: true)
        #expect(model.nextEpisodePrompt?.episode.id == "ep-2")
        #expect(model.nextEpisodePrompt?.secondsRemaining == 10)

        // Advance time near end and trigger Play Next; ep-1 progress must flush before target becomes ep-2.
        await model.handleTimeTick(positionMs: 96_000, durationMs: 100_000, isPlaying: true)
        await model.playNextEpisode()

        #expect(model.target == .episode(id: "ep-2"))
        #expect(model.isItemReady == false)
        #expect(model.nextEpisodePrompt == nil)
        #expect(client.progressReports().last == RecordedProgress(target: .episode(id: "ep-1"), positionMs: 96_000, durationMs: 100_000))
    }

    @Test @MainActor func mapsNoPlayableSourceAndUnsupportedDecodeErrors() async {
        let client = FakePlayerCinemaClient()
        var detail = Lumavault_Cinema_V1_NoPlayableSourceError()
        detail.target.movieID = "m-missing"
        detail.reason = .noAudio
        client.enqueueError(
            ConnectError(
                code: .failedPrecondition,
                message: "no playable source",
                details: [ConnectError.Detail(type: Lumavault_Cinema_V1_NoPlayableSourceError.protoMessageName, payload: try? detail.serializedData())]
            )
        )

        let model = CinemaPlayerSessionModel(target: .movie(id: "m-missing"), client: client)
        await model.load()
        #expect(model.state == .failed(.noPlayableSource(.noAudio)))

        // Unsupported decode failures map to .unsupportedFormat without retrying.
        let decodeClient = FakePlayerCinemaClient()
        decodeClient.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/m2?token=t1",
                expiresAt: Date().addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 120_000,
                movieTitle: "Decode Test"
            )
        )
        let decodeModel = CinemaPlayerSessionModel(target: .movie(id: "m-2"), client: decodeClient)
        await decodeModel.load()
        await decodeModel.handlePlaybackFailure(isUnsupportedDecode: true)
        #expect(decodeModel.state == .failed(.unsupportedFormat))
    }

    @Test @MainActor func switchesToABetterCopyAtTheCurrentPosition() async throws {
        let clock = MutableClock(Date(timeIntervalSince1970: 20_000))
        let client = FakePlayerCinemaClient()
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/old?token=t1",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-old"
            )
        )
        let model = CinemaPlayerSessionModel(target: .movie(id: "m-1"), client: client, clock: { clock.now })
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 600_000)
        #expect(model.currentStream?.titleKey == "movie:m-1")

        // The first tick starts the minute; nothing is asked until it passes.
        await model.handleTimeTick(positionMs: 1_000, durationMs: 600_000, isPlaying: true)
        clock.advance(by: 30)
        await model.handleTimeTick(positionMs: 31_000, durationMs: 600_000, isPlaying: true)
        #expect(client.fileCheckCount() == 0)

        // A failed check keeps playing and asks again next minute.
        client.enqueueFileError(ConnectError(code: .unavailable, message: "down"))
        clock.advance(by: 30)
        await model.handleTimeTick(positionMs: 61_000, durationMs: 600_000, isPlaying: true)
        #expect(client.fileCheckCount() == 1)
        #expect(model.currentStream?.mediaFileID == "file-old")

        // Same file: keep playing.
        client.enqueueFileID("file-old")
        clock.advance(by: 60)
        await model.handleTimeTick(positionMs: 61_000, durationMs: 600_000, isPlaying: true)
        #expect(client.fileCheckCount() == 2)
        #expect(model.currentStream?.mediaFileID == "file-old")

        // A new file whose playback fetch fails keeps the current stream playing.
        client.enqueueFileID("file-new")
        client.enqueueError(ConnectError(code: .unavailable, message: "down"))
        clock.advance(by: 60)
        await model.handleTimeTick(positionMs: 121_000, durationMs: 600_000, isPlaying: true)
        #expect(model.currentStream?.mediaFileID == "file-old")
        #expect(model.isItemReady)
        #expect(model.qualityUpgradedAt == nil)

        // A new file moves playback to it at the current position.
        client.enqueueFileID("file-new")
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/new?token=t2",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-new"
            )
        )
        clock.advance(by: 60)
        await model.handleTimeTick(positionMs: 181_000, durationMs: 600_000, isPlaying: true)
        let stream = try #require(model.currentStream)
        #expect(stream.mediaFileID == "file-new")
        #expect(stream.url.absoluteString.contains("token=t2"))
        #expect(model.pendingSeekMs == 181_000)
        #expect(!model.isItemReady)

        #expect(stream.continuesPlayback)

        // The notice waits until the better copy has actually played a few seconds.
        model.markReadyAfterSeek(positionMs: 181_000, durationMs: 600_000)
        #expect(model.qualityUpgradedAt == nil)
        await model.handleTimeTick(positionMs: 182_000, durationMs: 600_000, isPlaying: true)
        #expect(model.qualityUpgradedAt == nil)
        await model.handleTimeTick(positionMs: 184_000, durationMs: 600_000, isPlaying: true)
        #expect(model.qualityUpgradedAt == clock.now)
    }

    @Test @MainActor func goesBackToTheOldFileWhenTheBetterCopyFails() async throws {
        let clock = MutableClock(Date(timeIntervalSince1970: 40_000))
        let client = FakePlayerCinemaClient()
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/old?token=t1",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-old"
            )
        )
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/new?token=t2",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-new"
            )
        )
        client.enqueueFileID("file-new")
        let model = CinemaPlayerSessionModel(target: .movie(id: "m-1"), client: client, clock: { clock.now })
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 0, durationMs: 600_000, isPlaying: true)
        clock.advance(by: 60)
        await model.handleTimeTick(positionMs: 60_000, durationMs: 600_000, isPlaying: true)
        let upgraded = try #require(model.currentStream)
        #expect(upgraded.mediaFileID == "file-new")

        await model.handlePlaybackFailure(isUnsupportedDecode: true)
        let restored = try #require(model.currentStream)
        #expect(restored.mediaFileID == "file-old")
        #expect(restored.generation > upgraded.generation)
        #expect(restored.continuesPlayback)
        #expect(model.pendingSeekMs == 60_000)
        #expect(model.qualityUpgradedAt == nil)

        // The broken copy is not tried again.
        model.markReadyAfterSeek(positionMs: 60_000, durationMs: 600_000)
        client.enqueueFileID("file-new")
        clock.advance(by: 60)
        await model.handleTimeTick(positionMs: 120_000, durationMs: 600_000, isPlaying: true)
        #expect(client.fileCheckCount() == 2)
        #expect(model.currentStream?.mediaFileID == "file-old")
        #expect(model.currentStream?.generation == restored.generation)
    }

    @Test @MainActor func failsInsteadOfReplayingAnExpiredOldLink() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 45_000))
        let client = FakePlayerCinemaClient()
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/old?token=t1",
                expiresAt: clock.now.addingTimeInterval(30),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-old"
            )
        )
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/new?token=t2",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-new"
            )
        )
        client.enqueueFileID("file-new")
        let model = CinemaPlayerSessionModel(target: .movie(id: "m-1"), client: client, clock: { clock.now })
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 0, durationMs: 600_000, isPlaying: true)
        clock.advance(by: 60)
        await model.handleTimeTick(positionMs: 60_000, durationMs: 600_000, isPlaying: true)
        #expect(model.currentStream?.mediaFileID == "file-new")

        await model.handlePlaybackFailure(isUnsupportedDecode: true)
        #expect(model.state == .failed(.unsupportedFormat))
    }

    @Test @MainActor func dropsASwapWhenTheViewerPausesDuringTheFetch() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 50_000))
        let client = FakePlayerCinemaClient()
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/old?token=t1",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-old"
            )
        )
        let model = CinemaPlayerSessionModel(target: .movie(id: "m-1"), client: client, clock: { clock.now })
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 0, durationMs: 600_000, isPlaying: true)

        client.enqueueFileID("file-new")
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/new?token=t2",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-new"
            )
        )
        client.beforePlaybackReturns = {
            await model.handleTimeTick(positionMs: 60_500, durationMs: 600_000, isPlaying: false)
        }
        clock.advance(by: 60)
        await model.handleTimeTick(positionMs: 60_000, durationMs: 600_000, isPlaying: true)
        #expect(model.currentStream?.mediaFileID == "file-old")
        #expect(model.isItemReady)
    }

    @Test @MainActor func dropsALateReplyForTheEpisodeBeforeTheNext() async throws {
        let clock = MutableClock(Date(timeIntervalSince1970: 60_000))
        let client = FakePlayerCinemaClient()
        var first = makePlaybackResponse(
            url: "https://storage.example.com/v1/stream/a?token=t1",
            expiresAt: clock.now.addingTimeInterval(60),
            resumePositionMs: 0,
            durationMs: 600_000,
            movieTitle: nil,
            mediaFileID: "file-a"
        )
        first.nextEpisode.id = "ep-b"
        client.enqueuePlayback(first)
        let model = CinemaPlayerSessionModel(target: .episode(id: "ep-a"), client: client, clock: { clock.now })
        await model.load()
        model.markReadyAfterSeek(positionMs: 590_000, durationMs: 600_000)

        // An expiry refresh for episode A is in flight when the viewer moves on to episode B.
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/a?token=late",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: nil,
                mediaFileID: "file-a"
            )
        )
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/b?token=t2",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: nil,
                mediaFileID: "file-b"
            )
        )
        client.beforePlaybackReturns = {
            client.beforePlaybackReturns = nil
            await model.playNextEpisode()
        }
        clock.advance(by: 120)
        await model.handlePlaybackFailure(isUnsupportedDecode: false)

        let stream = try #require(model.currentStream)
        #expect(model.target == .episode(id: "ep-b"))
        #expect(stream.target == .episode(id: "ep-b"))
        #expect(stream.mediaFileID == "file-b")
    }

    @Test @MainActor func doesNotCheckTheFileWhilePaused() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 30_000))
        let client = FakePlayerCinemaClient()
        client.enqueuePlayback(
            makePlaybackResponse(
                url: "https://storage.example.com/v1/stream/m?token=t",
                expiresAt: clock.now.addingTimeInterval(3600),
                resumePositionMs: 0,
                durationMs: 600_000,
                movieTitle: "Heat",
                mediaFileID: "file-1"
            )
        )
        let model = CinemaPlayerSessionModel(target: .movie(id: "m-1"), client: client, clock: { clock.now })
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 0, durationMs: 600_000, isPlaying: true)
        clock.advance(by: 120)
        await model.handleTimeTick(positionMs: 0, durationMs: 600_000, isPlaying: false)
        #expect(client.fileCheckCount() == 0)
    }

    private func makePlaybackResponse(
        url: String,
        expiresAt: Date,
        resumePositionMs: UInt64,
        durationMs: UInt64,
        movieTitle: String?,
        mediaFileID: String = ""
    ) -> Lumavault_Cinema_V1_GetPlaybackResponse {
        var source = Lumavault_Cinema_V1_PlaybackSource()
        source.url = url
        source.mimeType = "application/vnd.apple.mpegurl"
        source.expiresAt = Google_Protobuf_Timestamp(date: expiresAt)

        var response = Lumavault_Cinema_V1_GetPlaybackResponse()
        response.sources = [source]
        response.resumePositionMs = resumePositionMs
        response.durationMs = durationMs
        response.mediaFileID = mediaFileID
        if let movieTitle {
            response.movie.id = "m-1"
            response.movie.title = movieTitle
        }
        return response
    }
}

private struct RecordedProgress: Equatable, Sendable {
    let target: PlaybackTarget
    let positionMs: UInt64
    let durationMs: UInt64
    var watchedAt: Date?
}

private final class MutableClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current: Date

    init(_ date: Date) { self.current = date }

    var now: Date {
        lock.withLock { current }
    }

    func advance(by seconds: TimeInterval) {
        lock.withLock { current = current.addingTimeInterval(seconds) }
    }
}

private final class FakePlayerCinemaClient: CinemaLibraryClient, @unchecked Sendable {
    private let lock = NSLock()
    private var playbackQueue: [Result<Lumavault_Cinema_V1_GetPlaybackResponse, Error>] = []
    private var reports: [RecordedProgress] = []
    private var reportErrors: [Error] = []
    private var fileIDs: [Result<String, Error>] = []
    // Runs while getPlayback is waiting, after it took its reply, to act out a race.
    var beforePlaybackReturns: (@MainActor () async -> Void)?
    // Runs while reportProgress is waiting, after the report was recorded, to act out a slow save.
    var beforeReportReturns: (@MainActor () async -> Void)?
    private var fileChecks = 0
    private var requestedQualities: [Lumavault_Cinema_V1_QualityTier] = []

    func playbackCallCount() -> Int {
        lock.withLock { requestedQualities.count }
    }

    // The quality each getPlayback call asked for, in order.
    func playbackQualities() -> [Lumavault_Cinema_V1_QualityTier] {
        lock.withLock { requestedQualities }
    }

    func enqueueFileID(_ id: String) {
        lock.withLock { fileIDs.append(.success(id)) }
    }

    func enqueueFileError(_ error: Error) {
        lock.withLock { fileIDs.append(.failure(error)) }
    }

    func fileCheckCount() -> Int {
        lock.withLock { fileChecks }
    }

    func enqueuePlayback(_ response: Lumavault_Cinema_V1_GetPlaybackResponse) {
        lock.withLock { playbackQueue.append(.success(response)) }
    }

    func enqueueError(_ error: Error) {
        lock.withLock { playbackQueue.append(.failure(error)) }
    }

    func progressReports() -> [RecordedProgress] {
        lock.withLock { reports }
    }

    func enqueueReportError(_ error: Error) {
        lock.withLock { reportErrors.append(error) }
    }

    func getHome() async throws -> Lumavault_Cinema_V1_GetHomeResponse {
        Lumavault_Cinema_V1_GetHomeResponse()
    }

    func listTitles(
        query: String,
        kind: Lumavault_Cinema_V1_CatalogKind,
        pageSize: Int32,
        pageToken: String
    ) async throws -> Lumavault_Cinema_V1_ListTitlesResponse {
        Lumavault_Cinema_V1_ListTitlesResponse()
    }

    func getMovie(movieID: String) async throws -> Lumavault_Cinema_V1_GetMovieResponse {
        Lumavault_Cinema_V1_GetMovieResponse()
    }

    func getSeries(seriesID: String) async throws -> Lumavault_Cinema_V1_GetSeriesResponse {
        Lumavault_Cinema_V1_GetSeriesResponse()
    }

    func getPlayback(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetPlaybackResponse {
        let next: Result<Lumavault_Cinema_V1_GetPlaybackResponse, Error> = lock.withLock {
            requestedQualities.append(capabilities.maxQuality)
            return playbackQueue.isEmpty ? .success(Lumavault_Cinema_V1_GetPlaybackResponse()) : playbackQueue.removeFirst()
        }
        if let hook = beforePlaybackReturns {
            await hook()
        }
        return try next.get()
    }

    func getDownloadOptions(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetDownloadOptionsResponse {
        Lumavault_Cinema_V1_GetDownloadOptionsResponse()
    }

    func startDownload(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_StartDownloadResponse {
        Lumavault_Cinema_V1_StartDownloadResponse()
    }

    func getPlaybackFile(target: PlaybackTarget) async throws -> String {
        let next: Result<String, Error> = lock.withLock {
            fileChecks += 1
            return fileIDs.isEmpty ? .success("") : fileIDs.removeFirst()
        }
        return try next.get()
    }

    func reportProgress(
        target: PlaybackTarget,
        positionMs: UInt64,
        durationMs: UInt64,
        watchedAt: Date?
    ) async throws -> Lumavault_Cinema_V1_ReportProgressResponse {
        let error: Error? = lock.withLock {
            reports.append(RecordedProgress(
                target: target,
                positionMs: positionMs,
                durationMs: durationMs,
                watchedAt: watchedAt
            ))
            return reportErrors.isEmpty ? nil : reportErrors.removeFirst()
        }
        if let hook = beforeReportReturns {
            await hook()
        }
        if let error {
            throw error
        }
        return Lumavault_Cinema_V1_ReportProgressResponse()
    }

    func setWatched(
        target: PlaybackTarget,
        watched: Bool
    ) async throws -> Lumavault_Cinema_V1_SetWatchedResponse {
        Lumavault_Cinema_V1_SetWatchedResponse()
    }

    func getMyListIDs() async throws -> Lumavault_Cinema_V1_GetMyListIdsResponse {
        Lumavault_Cinema_V1_GetMyListIdsResponse()
    }

    func addToMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {}

    func removeFromMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {}
}

// The viewer's quality choice, sent with GetPlayback and changed while a title plays.
@Suite
@MainActor
struct QualityChoicePlaybackTests {
    private let client = FakePlayerCinemaClient()
    private let clock = MutableClock(Date(timeIntervalSince1970: 70_000))
    private let quality = QualityCapSetting(defaults: UserDefaults(suiteName: "QualityChoice.\(UUID().uuidString)")!)

    private func enqueue(_ name: String, fileID: String = "file-1") {
        var source = Lumavault_Cinema_V1_PlaybackSource()
        source.url = "https://storage.example.com/\(name)"
        source.expiresAt = Google_Protobuf_Timestamp(date: clock.now.addingTimeInterval(3600))
        var response = Lumavault_Cinema_V1_GetPlaybackResponse()
        response.sources = [source]
        response.durationMs = 600_000
        response.mediaFileID = fileID
        response.qualityTiers = [.qualityTier4K, .qualityTier1080P]
        client.enqueuePlayback(response)
    }

    // A model playing the stream named first at 90 seconds.
    private func playingModel() async -> CinemaPlayerSessionModel {
        enqueue("first")
        let clock = clock
        let model = CinemaPlayerSessionModel(
            target: .movie(id: "m-1"),
            client: client,
            qualityCap: quality,
            clock: { clock.now }
        )
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 90_000, durationMs: 600_000, isPlaying: true)
        return model
    }

    @Test(arguments: [
        (QualityCap.auto, Lumavault_Cinema_V1_QualityTier.unspecified),
        (.uhd, .qualityTier4K),
        (.p1080, .qualityTier1080P),
        (.p720, .qualityTier720P),
        (.p480, .qualityTier480P),
    ])
    func eachChoiceIsSentAndAutoSendsNone(cap: QualityCap, tier: Lumavault_Cinema_V1_QualityTier) async {
        quality.cap = cap
        let model = await playingModel()
        #expect(client.playbackQualities() == [tier])
        #expect(model.currentStream?.qualities == [.uhd, .p1080])
    }

    @Test func aChangeReloadsAtTheSamePositionWithoutTheUpgradeNotice() async throws {
        let model = await playingModel()
        enqueue("second")
        quality.cap = .p720
        await model.reloadForQualityCap()

        #expect(client.playbackQualities() == [.unspecified, .qualityTier720P])
        let stream = try #require(model.currentStream)
        #expect(stream.url.lastPathComponent == "second")
        #expect(stream.continuesPlayback)
        #expect(model.pendingSeekMs == 90_000)

        model.markReadyAfterSeek(positionMs: 90_000, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 95_000, durationMs: 600_000, isPlaying: true)
        #expect(model.qualityUpgradedAt == nil)
    }

    @Test func aChangeThatCannotLoadKeepsTheStreamAndTheChoice() async {
        let model = await playingModel()
        let playing = model.state
        client.enqueueError(URLError(.notConnectedToInternet))
        quality.cap = .p480
        await model.reloadForQualityCap()

        #expect(model.state == playing)
        #expect(model.isItemReady)
        #expect(quality.cap == .p480)
    }

    @Test func aChangeThatWillNotPlayReturnsToTheOldStream() async {
        let model = await playingModel()
        enqueue("second", fileID: "file-2")
        quality.cap = .uhd
        await model.reloadForQualityCap()
        await model.handlePlaybackFailure(isUnsupportedDecode: true)

        #expect(model.currentStream?.url.lastPathComponent == "first")
        #expect(model.currentStream?.continuesPlayback == true)
        #expect(model.pendingSeekMs == 90_000)
        #expect(quality.cap == .uhd)
    }

    @Test func aSecondChangeBeforeTheFirstPlaysReturnsToTheStreamThatPlayed() async {
        let model = await playingModel()
        enqueue("second")
        quality.cap = .p720
        await model.reloadForQualityCap()
        enqueue("third")
        quality.cap = .p480
        await model.reloadForQualityCap()
        #expect(model.currentStream?.url.lastPathComponent == "third")
        await model.handlePlaybackFailure(isUnsupportedDecode: true)

        #expect(model.currentStream?.url.lastPathComponent == "first")
        #expect(model.pendingSeekMs == 90_000)
    }

    @Test func aSecondChangeDuringTheFetchWins() async {
        let model = await playingModel()
        enqueue("for-1080p")
        enqueue("for-480p")
        quality.cap = .p1080
        client.beforePlaybackReturns = {
            client.beforePlaybackReturns = nil
            quality.cap = .p480
        }
        await model.reloadForQualityCap()

        #expect(client.playbackQualities() == [.unspecified, .qualityTier1080P, .qualityTier480P])
        #expect(model.currentStream?.url.lastPathComponent == "for-480p")
    }

    @Test func aDownloadIgnoresAChange() async {
        let local = FakeLocalSource()
        local.items[.movie(id: "m-1")] = LocalPlaybackTests.item()
        let model = CinemaPlayerSessionModel(
            target: .movie(id: "m-1"),
            client: client,
            localSource: local,
            isOnline: { false },
            qualityCap: quality
        )
        await model.load()
        let playing = model.state
        quality.cap = .p480
        await model.reloadForQualityCap()

        #expect(model.state == playing)
        #expect(client.playbackCallCount() == 0)
    }
}

// A reload replaces the stream of the title that is playing: a quality pick, a better copy or
// an expired link. The viewer's play or pause carries through it.
@Suite
@MainActor
struct ReloadPlaybackTests {
    private let client = FakePlayerCinemaClient()
    private let clock = MutableClock(Date(timeIntervalSince1970: 80_000))
    private let quality = QualityCapSetting(defaults: UserDefaults(suiteName: "Reload.\(UUID().uuidString)")!)

    private func enqueue(_ name: String, expiresIn seconds: TimeInterval = 3600) {
        var source = Lumavault_Cinema_V1_PlaybackSource()
        source.url = "https://storage.example.com/\(name)"
        source.expiresAt = Google_Protobuf_Timestamp(date: clock.now.addingTimeInterval(seconds))
        var response = Lumavault_Cinema_V1_GetPlaybackResponse()
        response.sources = [source]
        response.durationMs = 600_000
        response.mediaFileID = "file-1"
        response.nextEpisode.id = "e-2"
        client.enqueuePlayback(response)
    }

    // A model playing the stream named first at 90 seconds.
    private func playingModel(expiresIn seconds: TimeInterval = 3600) async -> CinemaPlayerSessionModel {
        enqueue("first", expiresIn: seconds)
        let clock = clock
        let model = CinemaPlayerSessionModel(
            target: .episode(id: "e-1"),
            client: client,
            qualityCap: quality,
            clock: { clock.now }
        )
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 90_000, durationMs: 600_000, isPlaying: true)
        return model
    }

    @Test func aNewTitlePlaysByItself() async {
        let model = await playingModel()
        #expect(model.wantsPlayback)
    }

    @Test func aPausedTitleStaysPausedThroughAQualityPick() async {
        let model = await playingModel()
        model.viewerSetPlayback(false)
        enqueue("second")
        quality.cap = .p720
        await model.reloadForQualityCap()

        #expect(model.currentStream?.url.lastPathComponent == "second")
        #expect(!model.wantsPlayback)
    }

    @Test func aPauseWhileTheQualityPickLoadsIsKept() async {
        let model = await playingModel()
        enqueue("second")
        quality.cap = .p720
        client.beforePlaybackReturns = { model.viewerSetPlayback(false) }
        await model.reloadForQualityCap()

        #expect(model.currentStream?.url.lastPathComponent == "second")
        #expect(!model.wantsPlayback)
    }

    @Test func aPlayWhileTheQualityPickLoadsIsKept() async {
        let model = await playingModel()
        model.viewerSetPlayback(false)
        enqueue("second")
        quality.cap = .p720
        client.beforePlaybackReturns = { model.viewerSetPlayback(true) }
        await model.reloadForQualityCap()

        #expect(model.wantsPlayback)
    }

    @Test func aPausedTitleStaysPausedWhenAQualityPickWillNotPlay() async {
        let model = await playingModel()
        model.viewerSetPlayback(false)
        enqueue("second")
        quality.cap = .uhd
        await model.reloadForQualityCap()
        await model.handlePlaybackFailure(isUnsupportedDecode: true)

        #expect(model.currentStream?.url.lastPathComponent == "first")
        #expect(!model.wantsPlayback)
    }

    @Test func anExpiredLinkPlaysOnAfterItsRefresh() async {
        let model = await playingModel(expiresIn: 60)
        model.viewerSetPlayback(false)
        enqueue("fresh")
        clock.advance(by: 120)
        await model.handlePlaybackFailure(isUnsupportedDecode: false)

        #expect(model.currentStream?.url.lastPathComponent == "fresh")
        #expect(model.wantsPlayback)
    }

    @Test func aPauseWhileAnExpiredLinkRefreshesIsKept() async {
        let model = await playingModel(expiresIn: 60)
        enqueue("fresh")
        clock.advance(by: 120)
        client.beforePlaybackReturns = { model.viewerSetPlayback(false) }
        await model.handlePlaybackFailure(isUnsupportedDecode: false)

        #expect(model.currentStream?.url.lastPathComponent == "fresh")
        #expect(!model.wantsPlayback)
    }

    @Test func theNextEpisodePlaysByItselfAfterAPause() async {
        let model = await playingModel()
        model.viewerSetPlayback(false)
        enqueue("next")
        await model.playNextEpisode()

        #expect(model.target == .episode(id: "e-2"))
        #expect(model.wantsPlayback)
    }

    @Test func tryAgainPlaysByItself() async {
        let model = await playingModel()
        model.viewerSetPlayback(false)
        enqueue("again")
        await model.retry()

        #expect(model.wantsPlayback)
    }

    // Closing saves progress and then reloads the screens behind the player, so the save it
    // waits for must be the one already on its way, not a skipped duplicate.
    @Test func closingWaitsForTheSameReportStillOnItsWay() async {
        let model = await playingModel()
        let saved = Gate()
        client.beforeReportReturns = { await saved.wait() }
        let pause = Task { await model.handlePause() }
        while client.progressReports().isEmpty {
            await Task.yield()
        }

        var closed = false
        let close = Task {
            await model.handleDismiss()
            closed = true
        }
        for _ in 0..<50 {
            await Task.yield()
        }
        #expect(!closed)
        #expect(client.progressReports().count == 1)

        saved.open()
        await pause.value
        await close.value
        #expect(closed)
        #expect(client.progressReports().count == 1)
    }
}

// Holds callers of wait until open is called.
@MainActor
private final class Gate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func open() {
        isOpen = true
        waiters.forEach { $0.resume() }
        waiters = []
    }
}

// Finished downloads play from the device, online or offline.
@Suite
struct LocalPlaybackTests {
    static let assetURL = URL(fileURLWithPath: "/tmp/Library/com.apple.UserManagedAssets.A/ep.movpkg")

    static func item(positionMs: UInt64 = 0) -> LocalPlaybackItem {
        LocalPlaybackItem(
            assetURL: assetURL,
            title: "Severance",
            subtitle: "S1E1",
            artworkURL: "",
            audioTracks: [],
            originalLanguage: "en",
            titleKey: "series:s-1",
            devicePositionMs: positionMs
        )
    }

    static func episode(_ id: String) -> Lumavault_Cinema_V1_Episode {
        var episode = Lumavault_Cinema_V1_Episode()
        episode.id = id
        return episode
    }

    @Test @MainActor func aFinishedDownloadPlaysLocallyFromTheServersPosition() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 40_000))
        let client = FakePlayerCinemaClient()
        var response = Lumavault_Cinema_V1_GetPlaybackResponse()
        response.resumePositionMs = 30_000
        response.nextEpisode = Self.episode("ep-2")
        client.enqueuePlayback(response)
        let local = FakeLocalSource()
        local.items[.episode(id: "ep-1")] = Self.item(positionMs: 90_000)

        let model = CinemaPlayerSessionModel(
            target: .episode(id: "ep-1"),
            client: client,
            localSource: local,
            clock: { clock.now }
        )
        await model.load()

        let stream = model.currentStream
        #expect(stream?.isLocal == true)
        #expect(stream?.url == Self.assetURL)
        #expect(stream?.nextEpisode?.id == "ep-2")
        #expect(model.prepareInitialSeekOnReady(durationMs: 600_000) == 30_000)
        #expect(local.nextLookups == 0)

        // Plays on past the file check and saves both positions.
        model.markReadyAfterSeek(positionMs: 30_000, durationMs: 600_000)
        await model.handleTimeTick(positionMs: 30_000, durationMs: 600_000, isPlaying: true)
        clock.advance(by: 120)
        await model.handleTimeTick(positionMs: 150_000, durationMs: 600_000, isPlaying: true)
        #expect(client.fileCheckCount() == 0)
        #expect(local.saved.last == SavedPosition(target: .episode(id: "ep-1"), positionMs: 150_000))
        #expect(client.progressReports().last?.positionMs == 150_000)

        // A failure never asks for a fresh link, which a download does not need.
        clock.advance(by: 3600)
        await model.handlePlaybackFailure(isUnsupportedDecode: false)
        #expect(client.playbackCallCount() == 1)
        #expect(model.state == .failed(.network("Something went wrong playing this title.")))
    }

    @Test @MainActor func offlineThePlayerCallsNoServerMethod() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 50_000))
        let client = FakePlayerCinemaClient()
        let local = FakeLocalSource()
        local.items[.episode(id: "ep-1")] = Self.item(positionMs: 90_000)
        local.items[.episode(id: "ep-3")] = Self.item()
        local.next[.episode(id: "ep-1")] = Self.episode("ep-3")

        let model = CinemaPlayerSessionModel(
            target: .episode(id: "ep-1"),
            client: client,
            localSource: local,
            isOnline: { false },
            clock: { clock.now }
        )
        await model.load()
        #expect(model.prepareInitialSeekOnReady(durationMs: 100_000) == 90_000)
        #expect(model.currentStream?.nextEpisode?.id == "ep-3")

        model.markReadyAfterSeek(positionMs: 90_000, durationMs: 100_000)
        await model.handleTimeTick(positionMs: 91_000, durationMs: 100_000, isPlaying: true)
        clock.advance(by: 120)
        await model.handleTimeTick(positionMs: 95_000, durationMs: 100_000, isPlaying: true)
        await model.handlePause()
        await model.handleDidPlayToEndTime()
        await model.playNextEpisode()
        await model.handleDismiss()

        #expect(model.target == .episode(id: "ep-3"))
        #expect(model.currentStream?.isLocal == true)
        #expect(local.saved.last == SavedPosition(target: .episode(id: "ep-1"), positionMs: 100_000))
        #expect(client.playbackCallCount() == 0)
        #expect(client.fileCheckCount() == 0)
        #expect(client.progressReports().isEmpty)
        #expect(local.sends.isEmpty)
        // Offline reports wait in the queue with when they were watched.
        #expect(local.queued.first?.target == .episode(id: "ep-1"))
        #expect(local.queued.last?.positionMs == 100_000)
        #expect(local.queued.last?.watchedAt == clock.now)
    }

    @Test @MainActor func aReportFailingWhileStillOnlineIsQueued() async {
        let clock = MutableClock(Date(timeIntervalSince1970: 60_000))
        let client = FakePlayerCinemaClient()
        client.enqueueReportError(ConnectError(code: .unavailable, message: "server unreachable"))
        client.enqueueReportError(ConnectError(code: .notFound, message: "episode not found"))
        let local = FakeLocalSource()
        local.items[.episode(id: "ep-1")] = Self.item()

        let model = CinemaPlayerSessionModel(
            target: .episode(id: "ep-1"),
            client: client,
            localSource: local,
            clock: { clock.now }
        )
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 100_000)
        await model.handleTimeTick(positionMs: 20_000, durationMs: 100_000, isPlaying: true)
        await model.handlePause()

        // The live report carries no watched-at time; only the queued copy does.
        #expect(client.progressReports().first?.watchedAt == nil)
        #expect(local.queued == [RecordedProgress(
            target: .episode(id: "ep-1"),
            positionMs: 20_000,
            durationMs: 100_000,
            watchedAt: clock.now
        )])

        // A refusal that is not a network failure is not kept.
        await model.handleTimeTick(positionMs: 21_000, durationMs: 100_000, isPlaying: false)
        await model.handlePause()
        #expect(client.progressReports().count == 2)
        #expect(local.queued.count == 1)

        // Connect reports a failed DNS lookup as unknown, with the URL error beside it.
        client.enqueueReportError(ConnectError(
            code: .unknown,
            message: "A server with the specified hostname could not be found.",
            exception: URLError(.dnsLookupFailed)
        ))
        await model.handleTimeTick(positionMs: 22_000, durationMs: 100_000, isPlaying: false)
        await model.handlePause()
        #expect(local.queued.last?.positionMs == 22_000)
    }

    @Test @MainActor func aStreamsFailedReportIsNotQueued() async {
        let client = FakePlayerCinemaClient()
        var source = Lumavault_Cinema_V1_PlaybackSource()
        source.url = "https://api.example.test/hls/master.m3u8"
        var response = Lumavault_Cinema_V1_GetPlaybackResponse()
        response.sources = [source]
        client.enqueuePlayback(response)
        client.enqueueReportError(ConnectError(code: .unavailable, message: "server unreachable"))
        let local = FakeLocalSource()

        let model = CinemaPlayerSessionModel(target: .episode(id: "ep-1"), client: client, localSource: local)
        await model.load()
        #expect(model.currentStream?.isLocal == false)
        model.markReadyAfterSeek(positionMs: 0, durationMs: 100_000)
        await model.handleTimeTick(positionMs: 20_000, durationMs: 100_000, isPlaying: true)
        await model.handlePause()

        #expect(client.progressReports().count == 1)
        #expect(local.queued.isEmpty)
        #expect(local.sends.isEmpty)
    }

    @Test @MainActor func queuedProgressGoesBeforeAnOnlineDownloadPlays() async {
        let client = FakePlayerCinemaClient()
        var response = Lumavault_Cinema_V1_GetPlaybackResponse()
        response.resumePositionMs = 30_000
        client.enqueuePlayback(response)
        client.enqueuePlayback(response)
        let local = FakeLocalSource()
        local.items[.episode(id: "ep-1")] = Self.item(positionMs: 70_000)

        let model = CinemaPlayerSessionModel(target: .episode(id: "ep-1"), client: client, localSource: local)
        await model.load()
        #expect(local.sends == [.episode(id: "ep-1")])
        #expect(model.prepareInitialSeekOnReady(durationMs: 600_000) == 30_000)

        // While its report is still queued, the server's position is older than the device's.
        local.allQueuedSent = false
        await model.load()
        #expect(local.sends.count == 2)
        #expect(local.playbackCallsAtSend == [0, 1])
        #expect(client.playbackCallCount() == 2)
        #expect(model.prepareInitialSeekOnReady(durationMs: 600_000) == 70_000)
    }

    @Test @MainActor func aFailingGetPlaybackFallsBackToTheDevicePosition() async {
        let client = FakePlayerCinemaClient()
        client.enqueueError(ConnectError(code: .notFound, message: "episode not found"))
        let local = FakeLocalSource()
        local.items[.episode(id: "ep-1")] = Self.item(positionMs: 42_000)
        local.next[.episode(id: "ep-1")] = Self.episode("ep-2")

        let model = CinemaPlayerSessionModel(target: .episode(id: "ep-1"), client: client, localSource: local)
        await model.load()

        #expect(client.playbackCallCount() == 1)
        #expect(model.currentStream?.isLocal == true)
        #expect(model.currentStream?.nextEpisode?.id == "ep-2")
        #expect(model.prepareInitialSeekOnReady(durationMs: 600_000) == 42_000)
    }

    @Test @MainActor func aServerThatDoesNotAnswerFallsBackAfterTheTimeout() async {
        let client = FakePlayerCinemaClient()
        client.beforePlaybackReturns = { try? await Task.sleep(for: .seconds(5)) }
        let local = FakeLocalSource()
        local.serverTimeout = .milliseconds(50)
        local.items[.episode(id: "ep-1")] = Self.item(positionMs: 42_000)

        let model = CinemaPlayerSessionModel(target: .episode(id: "ep-1"), client: client, localSource: local)
        let started = Date()
        await model.load()

        #expect(Date().timeIntervalSince(started) < 2)
        #expect(model.currentStream?.isLocal == true)
        #expect(model.prepareInitialSeekOnReady(durationMs: 600_000) == 42_000)
    }

    @Test @MainActor func goingOfflineMidEpisodeOffersOnlyADownloadedNextEpisode() async {
        let client = FakePlayerCinemaClient()
        var response = Lumavault_Cinema_V1_GetPlaybackResponse()
        response.nextEpisode = Self.episode("ep-2")
        client.enqueuePlayback(response)
        let local = FakeLocalSource()
        local.items[.episode(id: "ep-1")] = Self.item()
        local.items[.episode(id: "ep-3")] = Self.item()
        local.next[.episode(id: "ep-1")] = Self.episode("ep-3")
        let network = MutableFlag(true)

        let model = CinemaPlayerSessionModel(
            target: .episode(id: "ep-1"),
            client: client,
            localSource: local,
            isOnline: { network.value }
        )
        await model.load()
        model.markReadyAfterSeek(positionMs: 0, durationMs: 100_000)
        await model.handleTimeTick(positionMs: 75_000, durationMs: 100_000, isPlaying: true)
        #expect(model.nextEpisodePrompt?.episode.id == "ep-2")

        network.value = false
        await model.handleTimeTick(positionMs: 76_000, durationMs: 100_000, isPlaying: true)
        #expect(model.nextEpisodePrompt?.episode.id == "ep-3")
        await model.playNextEpisode()
        #expect(model.target == .episode(id: "ep-3"))

        // With no later download, the prompt goes away rather than offer a stream.
        local.next = [:]
        model.markReadyAfterSeek(positionMs: 0, durationMs: 100_000)
        #expect(!model.hasNextEpisode)
        await model.handleTimeTick(positionMs: 90_000, durationMs: 100_000, isPlaying: true)
        #expect(model.nextEpisodePrompt == nil)
        #expect(client.playbackCallCount() == 1)
    }

    @Test @MainActor func offlineATitleThatIsNotDownloadedDoesNotPlay() async {
        let client = FakePlayerCinemaClient()
        let model = CinemaPlayerSessionModel(
            target: .movie(id: "m-1"),
            client: client,
            localSource: FakeLocalSource(),
            isOnline: { false }
        )
        await model.load()
        #expect(model.state == .failed(.network("Only finished downloads play offline.")))
        #expect(client.playbackCallCount() == 0)
    }
}

@MainActor
private final class MutableFlag {
    var value: Bool

    init(_ value: Bool) { self.value = value }
}

private struct SavedPosition: Equatable {
    let target: PlaybackTarget
    let positionMs: UInt64
}

@MainActor
private final class FakeLocalSource: LocalPlaybackSource {
    var serverTimeout: Duration = .seconds(3)
    var items: [PlaybackTarget: LocalPlaybackItem] = [:]
    var next: [PlaybackTarget: Lumavault_Cinema_V1_Episode] = [:]
    private(set) var saved: [SavedPosition] = []
    private(set) var nextLookups = 0
    private(set) var queued: [RecordedProgress] = []
    private(set) var sends: [PlaybackTarget] = []
    // How many GetPlayback calls had run when each send started.
    private(set) var playbackCallsAtSend: [Int] = []
    // What sendQueuedProgress answers: false when a report is still queued.
    var allQueuedSent = true

    func item(for target: PlaybackTarget) -> LocalPlaybackItem? {
        items[target]
    }

    func nextDownloadedEpisode(after target: PlaybackTarget) -> Lumavault_Cinema_V1_Episode? {
        nextLookups += 1
        return next[target]
    }

    func savePosition(target: PlaybackTarget, positionMs: UInt64, durationMs: UInt64) {
        saved.append(SavedPosition(target: target, positionMs: positionMs))
    }

    func queueProgress(target: PlaybackTarget, positionMs: UInt64, durationMs: UInt64, watchedAt: Date) {
        queued.append(RecordedProgress(
            target: target,
            positionMs: positionMs,
            durationMs: durationMs,
            watchedAt: watchedAt
        ))
    }

    func sendQueuedProgress(
        for target: PlaybackTarget,
        client: any CinemaLibraryClient,
        within timeout: Duration
    ) async -> Bool {
        sends.append(target)
        playbackCallsAtSend.append((client as? FakePlayerCinemaClient)?.playbackCallCount() ?? -1)
        return allQueuedSent
    }
}
