// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
@testable import CinemaCore
import Connect
import Foundation
import LumaVaultSDK
import Testing

@MainActor
@Suite
struct ProgressQueueTests {
    private static let start = Date(timeIntervalSince1970: 2_000_000)

    private static func report(
        _ id: String,
        at positionMs: UInt64,
        of durationMs: UInt64 = 100_000,
        minutesIn minutes: Double
    ) -> ProgressQueue.Report {
        ProgressQueue.Report(
            target: .movie(id: id),
            positionMs: positionMs,
            durationMs: durationMs,
            watchedAt: start.addingTimeInterval(minutes * 60)
        )
    }

    private static func sent(_ report: ProgressQueue.Report) -> SentProgress {
        SentProgress(
            target: report.target,
            positionMs: report.positionMs,
            durationMs: report.durationMs,
            watchedAt: report.watchedAt
        )
    }

    // user-1's folder holding one finished download, so the queue has somewhere to live.
    private func makeQueue(_ h: DownloadEngineHarness) throws -> ProgressQueue {
        try h.store.save([DownloadEngineHarness.movie("m1", state: .downloaded)])
        return ProgressQueue(store: h.store)
    }

    @Test func itKeepsTheNewestReportPerTitle() throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)

        queue.add(Self.report("m1", at: 20_000, minutesIn: 1))
        queue.add(Self.report("m2", at: 5_000, minutesIn: 2))
        queue.add(Self.report("m1", at: 40_000, minutesIn: 3))
        // Arrives late but was watched earlier.
        queue.add(Self.report("m1", at: 30_000, minutesIn: 2))

        #expect(Set(queue.load()) == [Self.report("m2", at: 5_000, minutesIn: 2), Self.report("m1", at: 40_000, minutesIn: 3)])
    }

    @Test func aFinishStillCountsWhenTheTitleStartedOver() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        let beforeFinish = Self.report("m1", at: 50_000, minutesIn: 0)
        let finish = Self.report("m1", at: 96_000, minutesIn: 1)
        let restarted = Self.report("m1", at: 4_000, minutesIn: 5)

        queue.add(beforeFinish)
        queue.add(finish)
        queue.add(Self.report("m1", at: 2_000, minutesIn: 3))
        queue.add(restarted)
        #expect(queue.load() == [beforeFinish, finish, restarted])

        // The finish goes before the newer position, so the server counts it before it is replaced.
        let client = RecordingProgressClient()
        #expect(await queue.send(client: client))
        #expect(client.sent == [beforeFinish, finish, restarted].map(Self.sent))
        #expect(queue.load().isEmpty)
    }

    @Test func aRewatchOfAFinishedTitleCountsAgain() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        let nearlyDone = Self.report("m1", at: 94_000, minutesIn: 3)
        let finish = Self.report("m1", at: 97_000, minutesIn: 4)

        queue.add(Self.report("m1", at: 2_000, minutesIn: 1))
        queue.add(Self.report("m1", at: 60_000, minutesIn: 2))
        queue.add(nearlyDone)
        queue.add(finish)
        queue.add(Self.report("m1", at: 96_000, minutesIn: 3.5))

        // The unfinished report marks the title unfinished again, so the finish adds a watch.
        #expect(queue.load() == [nearlyDone, finish])
        let client = RecordingProgressClient()
        #expect(await queue.send(client: client))
        #expect(client.sent == [nearlyDone, finish].map(Self.sent))
    }

    @Test func aNetworkFailureKeepsTheReports() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        let finish = Self.report("m1", at: 96_000, minutesIn: 1)
        let restarted = Self.report("m1", at: 4_000, minutesIn: 5)
        let other = Self.report("m2", at: 10_000, minutesIn: 2)
        queue.add(finish)
        queue.add(restarted)
        queue.add(other)

        let client = RecordingProgressClient()
        client.errors = [
            "movie:m1": ConnectError(code: .unavailable, message: "server unreachable"),
            "movie:m2": ConnectError(code: .internalError, message: "database restarting"),
        ]
        #expect(!(await queue.send(client: client)))
        // The newer report waits behind its title's finish rather than overtake it.
        #expect(client.sent == [Self.sent(finish), Self.sent(other)])
        #expect(Set(queue.load()) == [finish, restarted, other])
    }

    @Test func notFoundDropsOneAndTheRestStillGo() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        let gone = Self.report("m1", at: 20_000, minutesIn: 1)
        let refused = Self.report("m2", at: 20_000, minutesIn: 2)
        let bad = Self.report("m3", at: 20_000, minutesIn: 3)
        let fine = Self.report("m4", at: 20_000, minutesIn: 4)
        for report in [gone, refused, bad, fine] {
            queue.add(report)
        }

        let client = RecordingProgressClient()
        client.errors = [
            "movie:m1": ConnectError(code: .notFound, message: "movie not found"),
            "movie:m2": ConnectError(code: .permissionDenied, message: "no cinema access"),
            "movie:m3": ConnectError(code: .invalidArgument, message: "bad position"),
        ]
        #expect(await queue.send(client: client))
        #expect(client.sent == [gone, refused, bad, fine].map(Self.sent))
        #expect(queue.load().isEmpty)
    }

    @Test func onlyOneTitleCanBeSent() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        let playing = Self.report("m1", at: 20_000, minutesIn: 2)
        let other = Self.report("m2", at: 20_000, minutesIn: 1)
        queue.add(playing)
        queue.add(other)

        let client = RecordingProgressClient()
        #expect(await queue.send(client: client, only: .movie(id: "m1")))
        #expect(client.sent == [Self.sent(playing)])
        #expect(queue.load() == [other])
    }

    @Test func aServerThatDoesNotAnswerIsGivenUpOnAfterTheTimeout() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        let report = Self.report("m1", at: 20_000, minutesIn: 1)
        queue.add(report)

        let client = RecordingProgressClient()
        client.delay = .seconds(5)
        let started = Date()
        #expect(!(await queue.send(client: client, within: .milliseconds(50))))
        #expect(Date().timeIntervalSince(started) < 2)
        #expect(queue.load() == [report])
    }

    @Test func nothingIsQueuedWithoutTheFolder() {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = ProgressQueue(store: h.store)
        queue.add(Self.report("m1", at: 20_000, minutesIn: 1))
        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
    }

    // MARK: Reaching the server and signing out

    @Test func queuedReportsGoOnceTheAppReachesTheServer() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        let report = Self.report("m1", at: 50_000, minutesIn: 1)
        queue.add(report)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        let client = RecordingProgressClient()

        await owner.reachedServer(userID: "user-1", canWatch: true, client: client)
        #expect(client.sent == [Self.sent(report)])
        #expect(queue.load().isEmpty)
        #expect(owner.isReady(for: "user-1"))
    }

    @Test func lostAccessSendsNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        queue.add(Self.report("m1", at: 50_000, minutesIn: 1))
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        let client = RecordingProgressClient()

        await owner.reachedServer(userID: "user-1", canWatch: false, client: client)
        #expect(client.sent.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
    }

    @Test func signOutSendsThenClears() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.reachedServer(userID: "user-1", canWatch: true, client: nil)
        let report = Self.report("m1", at: 50_000, minutesIn: 1)
        queue.add(report)
        let client = RecordingProgressClient()

        await owner.signOut(isSignedIn: true, client: client)
        #expect(client.sent == [Self.sent(report)])
        #expect(!FileManager.default.fileExists(atPath: queue.fileURL.path))
        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
    }

    @Test func signOutBeforeThePersonIsConfirmedSendsNothing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let queue = try makeQueue(h)
        queue.add(Self.report("m1", at: 50_000, minutesIn: 1))
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        let client = RecordingProgressClient()

        // The folder may belong to someone else until the server confirms who is signed in.
        await owner.signOut(isSignedIn: true, client: client)
        #expect(client.sent.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: h.store.folder.path))
    }
}

struct SentProgress: Equatable {
    let target: PlaybackTarget
    let positionMs: UInt64
    let durationMs: UInt64
    let watchedAt: Date?
}

// Records ReportProgress calls; every other method is unused here.
@MainActor
final class RecordingProgressClient: CinemaLibraryClient, @unchecked Sendable {
    private(set) var sent: [SentProgress] = []
    // Keyed by target ID, thrown on every report for that title.
    var errors: [String: Error] = [:]
    var delay: Duration?

    nonisolated func reportProgress(
        target: PlaybackTarget,
        positionMs: UInt64,
        durationMs: UInt64,
        watchedAt: Date?
    ) async throws -> Lumavault_Cinema_V1_ReportProgressResponse {
        try await record(SentProgress(
            target: target,
            positionMs: positionMs,
            durationMs: durationMs,
            watchedAt: watchedAt
        ))
        return Lumavault_Cinema_V1_ReportProgressResponse()
    }

    private func record(_ report: SentProgress) async throws {
        if let delay {
            try await Task.sleep(for: delay)
        }
        sent.append(report)
        if let error = errors[report.target.id] {
            throw error
        }
    }

    nonisolated func getHome() async throws -> Lumavault_Cinema_V1_GetHomeResponse {
        Lumavault_Cinema_V1_GetHomeResponse()
    }

    nonisolated func listTitles(
        query: String,
        kind: Lumavault_Cinema_V1_CatalogKind,
        pageSize: Int32,
        pageToken: String
    ) async throws -> Lumavault_Cinema_V1_ListTitlesResponse {
        Lumavault_Cinema_V1_ListTitlesResponse()
    }

    nonisolated func getMovie(movieID: String) async throws -> Lumavault_Cinema_V1_GetMovieResponse {
        Lumavault_Cinema_V1_GetMovieResponse()
    }

    nonisolated func getSeries(seriesID: String) async throws -> Lumavault_Cinema_V1_GetSeriesResponse {
        Lumavault_Cinema_V1_GetSeriesResponse()
    }

    nonisolated func getPlayback(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetPlaybackResponse {
        Lumavault_Cinema_V1_GetPlaybackResponse()
    }

    nonisolated func getDownloadOptions(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetDownloadOptionsResponse {
        Lumavault_Cinema_V1_GetDownloadOptionsResponse()
    }

    nonisolated func startDownload(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_StartDownloadResponse {
        Lumavault_Cinema_V1_StartDownloadResponse()
    }

    nonisolated func getPlaybackFile(target: PlaybackTarget) async throws -> String {
        ""
    }

    nonisolated func setWatched(
        target: PlaybackTarget,
        watched: Bool
    ) async throws -> Lumavault_Cinema_V1_SetWatchedResponse {
        Lumavault_Cinema_V1_SetWatchedResponse()
    }

    nonisolated func getMyListIDs() async throws -> Lumavault_Cinema_V1_GetMyListIdsResponse {
        Lumavault_Cinema_V1_GetMyListIdsResponse()
    }

    nonisolated func addToMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {}

    nonisolated func removeFromMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {}
}
#endif
