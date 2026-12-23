// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
@testable import CinemaCore
import Foundation
import Testing

// Answers GetPlaybackFile and records each call.
final class FakePlaybackFiles: @unchecked Sendable {
    private let lock = NSLock()
    private var result: Result<String, any Error>
    private var targets: [PlaybackTarget] = []

    init(_ result: Result<String, any Error>) {
        self.result = result
    }

    var calls: [PlaybackTarget] {
        lock.withLock { targets }
    }

    func answer(_ target: PlaybackTarget) throws -> String {
        try lock.withLock {
            targets.append(target)
            return try result.get()
        }
    }
}

@MainActor
@Suite
struct FileChangeCheckTests {
    let id = "movie:m1"

    static func check(_ h: DownloadEngineHarness, files: FakePlaybackFiles) -> FileChangeCheck {
        FileChangeCheck(engine: h.engine, store: h.store) { try files.answer($0) }
    }

    // MARK: The foreground check

    @Test func aDifferentFileStopsAPausedDownloadWithTheUpdateMessage() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .paused)])
        await h.engine.activate(h.store)
        let files = FakePlaybackFiles(.success("file-new"))

        await Self.check(h, files: files).checkAll()

        let entry = try #require(h.engine.entry(id))
        #expect(entry.state == .stopped)
        #expect(entry.stopReason == .fileChanged)
        #expect(entry.stopReason?.message == "This title was updated. Download it again.")
        #expect(try h.saved().first?.stopReason == .fileChanged)
    }

    @Test func theSameFileKeepsARunningDownloadGoing() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let files = FakePlaybackFiles(.success("file-m1"))

        await Self.check(h, files: files).checkAll()

        #expect(files.calls == [.movie(id: "m1")])
        #expect(h.engine.entry(id)?.state == .waiting)
        #expect(h.wifi.cancelled.isEmpty)
    }

    @Test func noFileStopsAPausedDownloadWithTheRemovedMessage() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .paused)])
        await h.engine.activate(h.store)

        await Self.check(h, files: FakePlaybackFiles(.success(""))).checkAll()

        #expect(h.engine.entry(id)?.stopReason == .missingObject)
        #expect(h.engine.entry(id)?.stopReason?.message == "This title is no longer in the library.")
    }

    @Test func finishedAndStoppedDownloadsAreNeverChecked() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.makeAsset()
        try h.store.save([
            DownloadEngineHarness.movie("m1", state: .downloaded, assetPath: h.assetPath()),
            DownloadEngineHarness.movie("m2", state: .stopped),
        ])
        await h.engine.activate(h.store)
        let files = FakePlaybackFiles(.success(""))

        await Self.check(h, files: files).checkAll()

        #expect(files.calls.isEmpty)
        #expect(h.engine.entry("movie:m1")?.state == .downloaded)
    }

    @Test func aFailedCallLeavesTheDownloadAlone() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .paused)])
        await h.engine.activate(h.store)

        await Self.check(h, files: FakePlaybackFiles(.failure(URLError(.notConnectedToInternet)))).checkAll()

        #expect(h.engine.entry(id)?.state == .paused)
    }

    // MARK: Missing objects

    @Test func aConfirmedMissingObjectWithNoFileShowsTheRemovedMessage() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let files = FakePlaybackFiles(.success(""))
        let check = Self.check(h, files: files)
        check.attach()

        // The first not-found retries at once, without asking the server.
        h.wifi.send(1, id, .finished(.notFound))
        await h.engine.settle()
        #expect(h.wifi.started.count == 2)
        #expect(h.retries.delays.isEmpty)
        #expect(files.calls.isEmpty)

        h.wifi.send(2, id, .finished(.notFound))
        await check.lastCheck?.value

        let entry = try #require(h.engine.entry(id))
        #expect(entry.state == .stopped)
        #expect(entry.stopReason == .missingObject)
        #expect(entry.stopReason?.message == "This title is no longer in the library.")
        #expect(h.retries.pendingCount == 0)
    }

    @Test func aMasterTheServerNoLongerHasIsAMissingObject() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        let check = Self.check(h, files: FakePlaybackFiles(.success("")))
        check.attach()
        h.wifi.startError = NSError(domain: "CoreMediaErrorDomain", code: -12938)

        // Loading the master fails at once, retries once at once, then asks the server.
        try await h.engine.start(DownloadEngineHarness.movie())
        await h.engine.settle()
        await check.lastCheck?.value

        #expect(h.engine.entry(id)?.stopReason == .missingObject)
        #expect(h.retries.pendingCount == 0)
    }

    @Test func aMissingObjectUnderTheSameFileShowsTheUpdateMessage() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let check = Self.check(h, files: FakePlaybackFiles(.success("file-m1")))
        check.attach()

        h.wifi.send(1, id, .finished(.notFound))
        await h.engine.settle()
        h.wifi.send(2, id, .finished(.notFound))
        await check.lastCheck?.value

        #expect(h.engine.entry(id)?.stopReason == .fileChanged)
    }

    // The download link names one copy, which can go while the file it was made from stays.
    @Test func resumingAfterTheChosenCopyWasDeletedShowsTheUpdateMessage() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .paused)])
        await h.engine.activate(h.store)
        let check = Self.check(h, files: FakePlaybackFiles(.success("file-m1")))
        check.attach()
        // What AVFoundation throws when the master answers 404.
        h.wifi.startError = NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist, userInfo: [
            NSUnderlyingErrorKey: NSError(domain: "CoreMediaErrorDomain", code: -12938),
        ])

        await h.engine.resume(id)
        await h.engine.settle()
        await check.lastCheck?.value

        #expect(h.engine.entry(id)?.stopReason == .fileChanged)
        #expect(h.engine.entry(id)?.stopReason?.message == "This title was updated. Download it again.")
    }

    @Test func aPassingNotFoundDoesNotStopTheDownload() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let files = FakePlaybackFiles(.success(""))
        let check = Self.check(h, files: files)
        check.attach()

        h.wifi.send(1, id, .finished(.notFound))
        await h.engine.settle()
        // The retry fetches again, so the object was there after all.
        h.wifi.send(2, id, .progress(fraction: 0.1, bytesReceived: 10))
        h.wifi.send(2, id, .finished(.notFound))
        await h.engine.settle()

        #expect(files.calls.isEmpty)
        #expect(h.engine.entry(id)?.state == .waiting)
        #expect(h.wifi.started.count == 3)
    }

    @Test func aMissingObjectTheServerCantConfirmKeepsBackingOff() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let files = FakePlaybackFiles(.failure(URLError(.timedOut)))
        let check = Self.check(h, files: files)
        check.attach()

        h.wifi.send(1, id, .finished(.notFound))
        await h.engine.settle()
        h.wifi.send(2, id, .finished(.notFound))
        await check.lastCheck?.value

        #expect(files.calls.count == 1)
        #expect(h.engine.entry(id)?.state == .waiting)
        #expect(h.retries.delays == [.seconds(30)])
    }

    @Test func aMissingObjectSeenInTheBackgroundIsConfirmedAtTheFront() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        // No check is attached, as when iOS wakes the app without its screens.
        h.wifi.send(1, id, .finished(.notFound))
        await h.engine.settle()
        h.wifi.send(2, id, .finished(.notFound))
        #expect(h.engine.isMissingObject(id))
        #expect(h.engine.entry(id)?.state == .waiting)

        await Self.check(h, files: FakePlaybackFiles(.success("file-m1"))).checkAll()

        #expect(h.engine.entry(id)?.stopReason == .fileChanged)
    }

    @Test func aFailureBetweenNotFoundsClearsTheMissingObject() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        h.wifi.send(1, id, .finished(.notFound))
        await h.engine.settle()
        h.wifi.send(2, id, .finished(.notFound))
        await h.retries.fireAll()
        h.wifi.send(3, id, .finished(.other))
        #expect(!h.engine.isMissingObject(id))

        await Self.check(h, files: FakePlaybackFiles(.success("file-m1"))).checkAll()

        #expect(h.engine.entry(id)?.state == .waiting)
    }

    @Test func theForegroundCheckOpensThePersonsFolder() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .paused)])
        // A second folder at launch leaves the engine with none open.
        try DownloadIndexStore(userID: "user-2", homeDirectory: h.home)!.save([])
        await h.engine.launch()
        #expect(h.engine.store == nil)

        await Self.check(h, files: FakePlaybackFiles(.success("file-new"))).checkAll()

        #expect(h.engine.entry(id)?.stopReason == .fileChanged)
    }

    @Test func otherFailuresNeverAskTheServer() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let files = FakePlaybackFiles(.success(""))
        Self.check(h, files: files).attach()

        h.wifi.send(1, id, .finished(.other))
        await h.retries.fireAll()
        h.wifi.send(2, id, .finished(.other))

        #expect(files.calls.isEmpty)
        #expect(!h.engine.isMissingObject(id))
        #expect(h.engine.entry(id)?.state == .waiting)
    }

    // MARK: Spotting a 404

    @Test func anHTTPNotFoundIsAMissingObject() {
        let coreMedia = NSError(domain: "CoreMediaErrorDomain", code: -12938)
        let wrapped = NSError(domain: "AVFoundationErrorDomain", code: -11800, userInfo: [NSUnderlyingErrorKey: coreMedia])

        #expect(DownloadFailure(error: coreMedia) == .notFound)
        #expect(DownloadFailure(error: wrapped) == .notFound)
        #expect(DownloadFailure(error: URLError(.timedOut)) == .other)
        #expect(DownloadFailure(error: NSError(domain: "CoreMediaErrorDomain", code: -12660)) == .other)
    }
}
#endif
