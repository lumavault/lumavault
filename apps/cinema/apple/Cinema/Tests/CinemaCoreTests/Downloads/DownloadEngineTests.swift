// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import AVFoundation
@testable import CinemaCore
import Foundation
import Testing

@MainActor
@Suite
struct DownloadEngineTests {
    private let id = "movie:m1"

    // MARK: Start, pause and resume

    @Test func startRunsOneTaskAndFinishesAsImportant() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)

        try await h.engine.start(DownloadEngineHarness.movie())
        #expect(h.wifi.started == [.init(taskID: 1, entryID: id, source: .remote(DownloadEngineHarness.sourceURL))])
        #expect(h.cellular.started.isEmpty)
        #expect(h.engine.entry(id)?.state == .waiting)

        let asset = try h.makeAsset()
        h.wifi.send(1, id, .location(asset))
        #expect(try h.saved().first?.assetPath == h.assetPath())

        h.wifi.send(1, id, .progress(fraction: 0.5, bytesReceived: 400))
        #expect(h.engine.entry(id)?.state == .downloading)
        #expect(h.engine.entry(id)?.progress == 0.5)
        #expect(try h.saved().first?.state == .downloading)

        h.wifi.send(1, id, .finished(nil))
        let entry = try #require(try h.saved().first)
        #expect(entry.state == .downloaded)
        #expect(entry.progress == 1)
        #expect(entry.bytesDownloaded == 400)
        #expect(h.keptAssets.map(\.lastPathComponent) == ["movie.movpkg"])
    }

    @Test func pauseCancelsAndResumeContinuesThePartialAssetOnceTheCancelReportsIn() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let asset = try h.makeAsset()
        h.wifi.send(1, id, .location(asset))
        h.wifi.send(1, id, .progress(fraction: 0.3, bytesReceived: 300))

        h.engine.pause(id)
        #expect(h.wifi.cancelled == [1])
        #expect(try h.saved().first?.state == .paused)

        await h.engine.resume(id)
        #expect(h.wifi.started.count == 1)
        #expect(h.engine.entry(id)?.state == .waiting)

        h.wifi.deliverCancellations()
        await h.engine.settle()
        #expect(h.wifi.started.last?.source == .partial(asset))

        // Bytes keep counting from where the earlier task stopped.
        h.wifi.send(2, id, .progress(fraction: 0.4, bytesReceived: 50))
        #expect(h.engine.entry(id)?.bytesDownloaded == 350)
    }

    @Test func aPausedDownloadIgnoresItsCancelledTask() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        h.engine.pause(id)
        h.wifi.deliverCancellations()
        await h.engine.settle()
        #expect(h.engine.entry(id)?.state == .paused)
        #expect(h.wifi.started.count == 1)
    }

    @Test func resumeAfterAForceQuitStartsANewTaskOnThePartialAsset() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let asset = try h.makeAsset()
        try h.store.save([DownloadEngineHarness.movie(state: .downloading, assetPath: h.assetPath())])

        // A force-quit cancels the system's tasks, so none are running at the next launch.
        await h.engine.launch()
        #expect(h.engine.store?.folder == h.store.folder)
        #expect(h.wifi.started == [.init(taskID: 1, entryID: id, source: .partial(asset))])

        // The task the force-quit cancelled reports in late and changes nothing.
        h.wifi.send(77, id, .finished(.cancelled))
        await h.engine.settle()
        #expect(h.wifi.started.count == 1)
        #expect(h.engine.entry(id)?.state == .downloading)
    }

    @Test func aRelaunchReconnectsToTasksStillRunning() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .downloading)])
        h.wifi.running = [RunningDownloadTask(taskID: 41, entryID: id)]

        await h.engine.launch()
        #expect(h.wifi.started.isEmpty)
        h.wifi.send(41, id, .location(try h.makeAsset()))
        h.wifi.send(41, id, .finished(nil))
        #expect(h.engine.entry(id)?.state == .downloaded)
    }

    @Test func aLocationNamedAfterPauseStillResumesThePartialAsset() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        h.engine.pause(id)

        let asset = try h.makeAsset()
        h.wifi.send(1, id, .location(asset))
        #expect(try h.saved().first?.assetPath == h.assetPath())

        await h.engine.resume(id)
        h.wifi.deliverCancellations()
        await h.engine.settle()
        #expect(h.wifi.started.last?.source == .partial(asset))
    }

    @Test func bytesFromATaskOfAnEarlierLaunchAreNotCountedTwice() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var saved = DownloadEngineHarness.movie(state: .downloading)
        saved.bytesDownloaded = 1_000
        try h.store.save([saved])
        h.wifi.running = [RunningDownloadTask(taskID: 41, entryID: id)]

        await h.engine.launch()
        h.wifi.send(41, id, .progress(fraction: 0.5, bytesReceived: 1_200))
        #expect(h.engine.entry(id)?.bytesDownloaded == 1_200)
        h.wifi.send(41, id, .progress(fraction: 0.6, bytesReceived: 1_300))
        #expect(h.engine.entry(id)?.bytesDownloaded == 1_300)
    }

    @Test func repeatedSystemCancelsBackOff() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        h.wifi.send(1, id, .finished(.cancelled))
        await h.engine.settle()
        h.wifi.send(2, id, .finished(.cancelled))
        await h.engine.settle()
        #expect(h.wifi.started.count == 2)
        #expect(h.retries.delays == [.seconds(30)])
    }

    @Test func aSystemCancelResumesAtOnce() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        h.wifi.send(1, id, .finished(.cancelled))
        await h.engine.settle()
        #expect(h.wifi.started.count == 2)
        #expect(h.retries.delays.isEmpty)
    }

    @Test func tasksForDownloadsTheIndexDoesNotListAreCancelled() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .paused)])
        h.wifi.running = [
            RunningDownloadTask(taskID: 5, entryID: "movie:gone"),
            RunningDownloadTask(taskID: 6, entryID: id),
        ]

        await h.engine.launch()
        #expect(h.wifi.cancelled.sorted() == [5, 6])
        #expect(h.wifi.started.isEmpty)
    }

    // MARK: Passing failures

    @Test func aServerOutageWaitsBacksOffAndResumes() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let asset = try h.makeAsset()
        h.wifi.send(1, id, .location(asset))
        h.wifi.send(1, id, .progress(fraction: 0.2, bytesReceived: 10))

        h.wifi.send(1, id, .finished(.other))
        #expect(h.engine.entry(id)?.state == .waiting)
        #expect(h.retries.delays == [.seconds(30)])

        await h.retries.fireAll()
        #expect(h.wifi.started.last?.source == .partial(asset))
        h.wifi.send(2, id, .finished(.other))
        #expect(h.retries.delays == [.seconds(30), .seconds(60)])

        // The NAS is back: progress resets the backoff.
        await h.retries.fireAll()
        h.wifi.send(3, id, .progress(fraction: 0.3, bytesReceived: 5))
        #expect(h.engine.entry(id)?.state == .downloading)
        h.wifi.send(3, id, .finished(.other))
        #expect(h.retries.delays.last == .seconds(30))
    }

    @Test func aFailedStartWaitsForTheBackoff() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        h.wifi.startError = URLError(.cannotConnectToHost)

        try await h.engine.start(DownloadEngineHarness.movie())
        #expect(h.engine.entry(id)?.state == .waiting)
        #expect(h.retries.delays == [.seconds(30)])

        h.wifi.startError = nil
        await h.retries.fireAll()
        #expect(h.wifi.started.count == 1)
    }

    @Test func comingToTheFrontRetriesWaitingDownloadsAtOnce() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        h.wifi.send(1, id, .finished(.other))
        #expect(h.retries.pendingCount == 1)

        await h.engine.retryWaiting()
        #expect(h.wifi.started.count == 2)
        #expect(h.retries.pendingCount == 0)
    }

    @Test func retryDelayDoublesToTenMinutes() {
        let delays = (1...7).map(DownloadEngine.retryDelay(afterFailures:))
        #expect(delays == [.seconds(30), .seconds(60), .seconds(120), .seconds(240), .seconds(480), .seconds(600), .seconds(600)])
    }

    // MARK: Cellular setting

    @Test func cellularIsOffByDefault() {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        #expect(DownloadSettings(defaults: h.defaults).allowsCellular == false)
        #expect(h.engine.network == .wifiOnly)
    }

    @Test func flippingCellularMovesRunningAndWaitingDownloadsToTheOtherSession() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie("m1"))
        try await h.engine.start(DownloadEngineHarness.movie("m2"))
        let asset = try h.makeAsset()
        h.wifi.send(1, id, .location(asset))
        h.wifi.send(2, "movie:m2", .finished(.other))

        await h.engine.setAllowsCellular(true)
        #expect(DownloadSettings(defaults: h.defaults).allowsCellular)
        #expect(h.wifi.cancelled == [1])
        // The waiting download moves at once; the running one once its cancel reports in.
        #expect(h.cellular.started.map(\.entryID) == ["movie:m2"])

        h.wifi.deliverCancellations()
        await h.engine.settle()
        #expect(h.cellular.started.last == .init(taskID: 1_002, entryID: id, source: .partial(asset)))

        // Turning it off again moves them back.
        await h.engine.setAllowsCellular(false)
        #expect(h.cellular.cancelled.sorted() == [1_001, 1_002])
        h.cellular.deliverCancellations()
        await h.engine.settle()
        #expect(h.wifi.started.suffix(2).map(\.entryID).sorted() == [id, "movie:m2"])
    }

    @Test func aRelaunchMovesTasksLeftOnTheOtherSession() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .downloading)])
        h.cellular.running = [RunningDownloadTask(taskID: 9, entryID: id)]

        await h.engine.launch()
        #expect(h.cellular.cancelled == [9])
        h.cellular.deliverCancellations()
        await h.engine.settle()
        #expect(h.wifi.started.map(\.entryID) == [id])
    }

    @Test func aFlipDuringAStartRunsAgainOnTheOtherSession() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        h.wifi.holdsStarts = true
        let starting = Task { try await h.engine.start(DownloadEngineHarness.movie()) }
        while h.wifi.heldStartCount == 0 {
            await Task.yield()
        }

        await h.engine.setAllowsCellular(true)
        h.wifi.releaseStarts()
        try await starting.value
        #expect(h.wifi.cancelled == [1])
        h.wifi.deliverCancellations()
        await h.engine.settle()
        #expect(h.cellular.started.map(\.entryID) == [id])
    }

    // MARK: Stop reasons

    @Test func aFullDiskStopsTheDownload() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        h.wifi.send(1, id, .finished(.diskFull))
        let entry = try #require(try h.saved().first)
        #expect(entry.state == .stopped)
        #expect(entry.stopReason == .fullDisk)
        #expect(h.retries.delays.isEmpty)

        await h.engine.resume(id)
        #expect(h.wifi.started.count == 1)
    }

    @Test func anExpiredLinkStopsInsteadOfStarting() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie(expiresAt: h.now))

        #expect(h.wifi.started.isEmpty)
        #expect(h.engine.entry(id)?.stopReason == .expired)
    }

    @Test func aFailureAfterTheLinkExpiresStopsInsteadOfWaiting() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie(expiresAt: h.now.addingTimeInterval(60)))

        h.now = h.now.addingTimeInterval(120)
        h.wifi.send(1, id, .finished(.other))
        #expect(h.engine.entry(id)?.stopReason == .expired)
        #expect(h.retries.delays.isEmpty)
    }

    @Test(arguments: [DownloadStopReason.missingObject, .fileChanged])
    func stopCancelsTheTaskAndResumeCannotContinue(reason: DownloadStopReason) async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        h.engine.stop(id, reason: reason)
        #expect(h.wifi.cancelled == [1])
        #expect(try h.saved().first?.stopReason == reason)

        h.wifi.deliverCancellations()
        await h.engine.resume(id)
        await h.engine.settle()
        #expect(h.wifi.started.count == 1)
        #expect(h.engine.entry(id)?.state == .stopped)
    }

    @Test func eachStopReasonHasItsMessage() {
        #expect(DownloadStopReason.fullDisk.message == "Not enough space on this device.")
        #expect(DownloadStopReason.expired.message == "This download expired. Download it again.")
        #expect(DownloadStopReason.missingObject.message == "This title is no longer in the library.")
        #expect(DownloadStopReason.fileChanged.message == "This title was updated. Download it again.")
        #expect(DownloadStopReason.removedFromDevice.message == "Removed from this device. Download it again.")
        #expect(DownloadStopReason.notSaved.message == "This download couldn't be saved. Download it again.")
    }

    @Test func aFinishWithNoLocationStopsInsteadOfShowingDownloaded() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        h.wifi.send(1, id, .location(URL(fileURLWithPath: "/elsewhere/movie.movpkg")))
        h.wifi.send(1, id, .finished(nil))
        let entry = try #require(try h.saved().first)
        #expect(entry.state == .stopped)
        #expect(entry.stopReason == .notSaved)
        #expect(h.keptAssets.isEmpty)
    }

    @Test func anUnknownLocationReplacesAnEarlierKnownOne() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        // Keeping the old path would call the video known, and the next sweep would delete it.
        h.wifi.send(1, id, .location(try h.makeAsset("partial.movpkg")))
        h.wifi.send(1, id, .location(URL(fileURLWithPath: "/elsewhere/movie.movpkg")))
        #expect(try h.saved().first?.assetPath == "")
        h.wifi.send(1, id, .finished(nil))
        #expect(h.engine.entry(id)?.stopReason == .notSaved)
    }

    @Test func failuresMapFromSystemErrors() {
        #expect(DownloadFailure(error: URLError(.cancelled)) == .cancelled)
        #expect(DownloadFailure(error: NSError(domain: AVFoundationErrorDomain, code: AVError.Code.diskFull.rawValue)) == .diskFull)
        let wrapped = NSError(
            domain: AVFoundationErrorDomain,
            code: AVError.Code.unknown.rawValue,
            userInfo: [NSUnderlyingErrorKey: NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))]
        )
        #expect(DownloadFailure(error: wrapped) == .diskFull)
        #expect(DownloadFailure(error: URLError(.timedOut)) == .other)
        #expect(DownloadFailure(error: URLError(.fileDoesNotExist)) == .other)
    }

    // MARK: Missing files and the sweep

    @Test func aFinishedDownloadWhoseAssetIsGoneShowsRemoved() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.makeAsset("kept.movpkg")
        try h.store.save([
            DownloadEngineHarness.movie("m1", state: .downloaded, assetPath: h.assetPath("gone.movpkg")),
            DownloadEngineHarness.movie("m2", state: .downloaded, assetPath: h.assetPath("kept.movpkg")),
        ])

        await h.engine.launch()
        let saved = try h.saved()
        #expect(saved[0].state == .stopped)
        #expect(saved[0].stopReason == .removedFromDevice)
        #expect(saved[1].state == .downloaded)
    }

    @Test func theLaunchSweepDeletesAssetsTheIndexDoesNotList() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let listed = try h.makeAsset("listed.movpkg")
        let orphan = try h.makeAsset("orphan.movpkg")
        try h.store.save([DownloadEngineHarness.movie(state: .paused, assetPath: h.assetPath("listed.movpkg"))])

        await h.engine.launch()
        #expect(FileManager.default.fileExists(atPath: listed.path))
        #expect(!FileManager.default.fileExists(atPath: orphan.path))
    }

    @Test(arguments: [DownloadState.waiting, .downloading, .paused, .stopped])
    func theSweepLeavesEverythingWhileADownloadHasNoKnownLocation(state: DownloadState) async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let unaccounted = try h.makeAsset("unaccounted.movpkg")
        try h.makeAsset("listed.movpkg")
        try h.store.save([
            DownloadEngineHarness.movie("m1", state: state),
            DownloadEngineHarness.movie("m2", state: .downloaded, assetPath: h.assetPath("listed.movpkg")),
        ])

        await h.engine.launch()
        #expect(FileManager.default.fileExists(atPath: unaccounted.path))
    }

    @Test func aDownloadSavedWithNoLocationKeepsItsVideoUntilDownloadedAgain() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let old = try h.makeAsset("old.movpkg")
        try h.store.save([DownloadEngineHarness.movie(state: .downloaded)])

        // The first launch after the update, and any later one, only change what the list says.
        for _ in 1...2 {
            await h.makeEngine().launch()
            #expect(try h.saved().first?.state == .stopped)
            #expect(try h.saved().first?.stopReason == .notSaved)
            #expect(FileManager.default.fileExists(atPath: old.path))
        }

        try await h.engine.start(DownloadEngineHarness.movie())
        let new = try h.makeAsset("new.movpkg")
        h.wifi.send(1, id, .location(new))
        h.wifi.send(1, id, .finished(nil))
        await h.makeEngine().launch()
        #expect(h.engine.entry(id)?.state == .downloaded)
        #expect(FileManager.default.fileExists(atPath: new.path))
        #expect(!FileManager.default.fileExists(atPath: old.path))
    }

    @Test func theSweepLeavesEverythingWhenAnIndexCannotBeRead() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let orphan = try h.makeAsset("orphan.movpkg")
        try FileManager.default.createDirectory(at: h.store.folder, withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: h.store.indexURL)

        await h.engine.launch()
        #expect(h.engine.isIndexUnreadable)
        #expect(FileManager.default.fileExists(atPath: orphan.path))
    }

    @Test func withNoPersonFolderTheSweepDeletesEveryAsset() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let orphan = try h.makeAsset("orphan.movpkg")

        await h.engine.launch()
        #expect(h.engine.store == nil)
        #expect(!FileManager.default.fileExists(atPath: orphan.path))
    }

    // MARK: Delete and variants

    @Test func deleteCancelsTheTaskThenRemovesAssetAndEntry() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let asset = try h.makeAsset()
        h.wifi.send(1, id, .location(asset))

        await h.engine.delete(try #require(h.engine.entry(id)))
        #expect(h.wifi.cancelled == [1])
        #expect(!FileManager.default.fileExists(atPath: asset.path))
        #expect(try h.saved().isEmpty)
    }

    @Test func deleteUsesTheSavedLocationEvenFromAnOlderCopy() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        let staleCopy = try #require(h.engine.entry(id))
        let asset = try h.makeAsset()
        h.wifi.send(1, id, .location(asset))

        await h.engine.delete(staleCopy)
        #expect(!FileManager.default.fileExists(atPath: asset.path))
    }

    @Test func aLateLocationFromADeletedTaskNeverReachesTheNewEntry() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())

        // Download again: the old task is cancelled by the delete, then names its old asset.
        try await h.engine.start(DownloadEngineHarness.movie())
        let old = try h.makeAsset("old.movpkg")
        h.wifi.send(1, id, .location(old))
        #expect(h.engine.entry(id)?.assetPath == "")
    }

    @Test func aDeleteAfterAPauseStillDropsTheOldTasksLateLocation() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        h.engine.pause(id)
        await h.engine.delete(try #require(h.engine.entry(id)))

        try await h.engine.start(DownloadEngineHarness.movie())
        h.wifi.send(1, id, .location(try h.makeAsset("old.movpkg")))
        #expect(h.engine.entry(id)?.assetPath == "")
    }

    @Test func aMissingPartialStartsOverFromTheLink() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var saved = DownloadEngineHarness.movie(state: .downloading, assetPath: h.assetPath("gone.movpkg"))
        saved.bytesDownloaded = 500
        saved.progress = 0.4
        try h.store.save([saved])

        await h.engine.launch()
        #expect(h.wifi.started.map(\.source) == [.remote(DownloadEngineHarness.sourceURL)])
        let entry = try #require(try h.saved().first)
        #expect(entry.assetPath == "")
        #expect(entry.bytesDownloaded == 0)
        #expect(entry.progress == 0)
    }

    @Test func retryingBeforeLaunchFinishesReconnectsFirst() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie(state: .downloading)])
        h.wifi.running = [RunningDownloadTask(taskID: 41, entryID: id)]

        await h.engine.retryWaiting()
        #expect(h.engine.store?.folder == h.store.folder)
        #expect(h.wifi.started.isEmpty)
    }

    @Test func nothingStartsWhileADeleteRemovesTheAsset() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        await h.engine.activate(h.store)
        try await h.engine.start(DownloadEngineHarness.movie())
        h.wifi.send(1, id, .finished(.other))

        let entry = try #require(h.engine.entry(id))
        let deleting = Task { await h.engine.delete(entry) }
        while !h.engine.deleting.contains(id), !h.engine.entries.isEmpty {
            await Task.yield()
        }
        await h.engine.retryWaiting()
        _ = await deleting.value
        #expect(h.wifi.started.count == 1)
        #expect(h.engine.entries.isEmpty)
    }

    @Test func anEntryWithNoAssetAndNoLinkShowsRemoved() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        var saved = DownloadEngineHarness.movie(state: .downloading)
        saved.sourceURL = nil
        try h.store.save([saved])

        await h.engine.launch()
        #expect(h.wifi.started.isEmpty)
        #expect(h.engine.entry(id)?.stopReason == .removedFromDevice)
    }

    @Test func prefersSurroundAudioThenTheHighestBitRate() {
        let candidates = [
            DownloadVariantCandidate(channelCount: 2, peakBitRate: 9_000_000),
            DownloadVariantCandidate(channelCount: 6, peakBitRate: 4_000_000),
            DownloadVariantCandidate(channelCount: 6, peakBitRate: 6_000_000),
        ]
        #expect(DownloadVariantCandidate.preferredIndex(candidates) == 2)
        #expect(DownloadVariantCandidate.preferredIndex([]) == nil)
    }
}
#endif
