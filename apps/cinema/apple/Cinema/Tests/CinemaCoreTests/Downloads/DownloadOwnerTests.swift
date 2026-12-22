// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
@testable import CinemaCore
import Foundation
import Testing

@MainActor
@Suite
struct DownloadOwnerTests {
    private let running = "movie:m1"
    private let waiting = "movie:m2"
    private let pausedByUser = "movie:m3"
    private let finished = "movie:m4"

    // user-1's folder with a running, a waiting, a user-paused and a finished download, each
    // but the waiting one with its asset. Launch starts tasks for the running and waiting ones.
    private func seedUserOne(_ h: DownloadEngineHarness) async throws -> [URL] {
        let assets = [try h.makeAsset("m1.movpkg"), try h.makeAsset("m3.movpkg"), try h.makeAsset("m4.movpkg")]
        try h.store.save([
            DownloadEngineHarness.movie("m1", state: .downloading, assetPath: h.assetPath("m1.movpkg")),
            DownloadEngineHarness.movie("m2", state: .waiting),
            DownloadEngineHarness.movie("m3", state: .paused, assetPath: h.assetPath("m3.movpkg")),
            DownloadEngineHarness.movie("m4", state: .downloaded, assetPath: h.assetPath("m4.movpkg")),
        ])
        await h.engine.launch()
        #expect(h.wifi.started.map(\.entryID) == [running, waiting])
        return assets
    }

    private func exists(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: url.path)
    }

    private func expectGone(_ h: DownloadEngineHarness, assets: [URL]) {
        for asset in assets {
            #expect(!exists(asset))
        }
        #expect(!exists(h.store.folder))
        #expect(DownloadIndexStore.userIDs(homeDirectory: h.home).isEmpty)
    }

    // MARK: Delete paths

    @Test func signOutCancelsTasksThenDeletesAssetsAndFolder() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let assets = try await seedUserOne(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.reachedServer(userID: "user-1", canWatch: true, client: nil)
        #expect(owner.isReady(for: "user-1"))

        await owner.signOut(isSignedIn: true, client: nil)
        #expect(Set(h.wifi.cancelled) == [1, 2])
        expectGone(h, assets: assets)
        #expect(h.engine.entries.isEmpty)
        #expect(!owner.isReady(for: "user-1"))
    }

    @Test func aDifferentPersonSigningInDeletesThePreviousPersonsDownloadsFirst() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let assets = try await seedUserOne(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        #expect(!owner.isReady(for: "user-2"))

        await owner.reachedServer(userID: "user-2", canWatch: true, client: nil)
        #expect(Set(h.wifi.cancelled) == [1, 2])
        expectGone(h, assets: assets)
        #expect(owner.isReady(for: "user-2"))
    }

    @Test func lostCinemaAccessDeletesThePersonsDownloads() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let assets = try await seedUserOne(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)

        await owner.reachedServer(userID: "user-1", canWatch: false, client: nil)
        #expect(Set(h.wifi.cancelled) == [1, 2])
        expectGone(h, assets: assets)
        #expect(owner.isReady(for: "user-1"))
    }

    @Test func foldersTheEngineHasNotOpenedAreDeletedFromTheirIndex() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let first = try h.makeAsset("a.movpkg")
        let second = try h.makeAsset("b.movpkg")
        try h.store.save([DownloadEngineHarness.movie("m1", state: .downloaded, assetPath: h.assetPath("a.movpkg"))])
        let other = try #require(DownloadIndexStore(userID: "user-0", homeDirectory: h.home))
        try other.save([DownloadEngineHarness.movie("m1", state: .paused, assetPath: h.assetPath("b.movpkg"))])
        // With two folders on the device the engine opens neither.
        await h.engine.launch()
        #expect(h.engine.store == nil)

        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.reachedServer(userID: "user-2", canWatch: true, client: nil)
        #expect(!exists(first))
        #expect(!exists(second))
        #expect(DownloadIndexStore.userIDs(homeDirectory: h.home).isEmpty)
    }

    @Test func anUnreadableIndexStillLeavesNoAssetsAndNoStaleState() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let asset = try h.makeAsset("a.movpkg")
        try FileManager.default.createDirectory(at: h.store.folder, withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: h.store.indexURL)
        await h.engine.launch()
        #expect(h.engine.isIndexUnreadable)

        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.reachedServer(userID: "user-2", canWatch: true, client: nil)
        expectGone(h, assets: [asset])
        #expect(!h.engine.isIndexUnreadable)
        #expect(h.engine.entries.isEmpty)
    }

    @Test func signOutDeletesAVideoWhoseLocationIsUnknown() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let asset = try h.makeAsset("a.movpkg")
        try h.store.save([DownloadEngineHarness.movie("m1", state: .downloaded)])
        await h.engine.launch()
        #expect(exists(asset))

        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.signOut(isSignedIn: true, client: nil)
        expectGone(h, assets: [asset])
    }

    // MARK: A rejected session

    @Test func aRejectedSessionPausesAndTheSamePersonResumesAfterARelaunch() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let assets = try await seedUserOne(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)

        await owner.sessionRejected()
        #expect(Set(h.wifi.cancelled) == [1, 2])
        let afterReject = try h.saved()
        #expect(afterReject.map(\.state) == [.paused, .paused, .paused, .downloaded])
        for asset in assets {
            #expect(exists(asset))
        }
        h.wifi.deliverCancellations()

        // The app is closed and opened again before the person signs back in.
        h.makeEngine()
        await h.engine.launch()
        #expect(h.wifi.started.count == 2)
        let relaunched = DownloadOwner(engine: h.engine, homeDirectory: h.home)

        await relaunched.reachedServer(userID: "user-1", canWatch: true, client: nil)
        #expect(h.wifi.started.count == 4)
        #expect(Set(h.wifi.started.suffix(2).map(\.entryID)) == [running, waiting])
        #expect(h.engine.entry(running)?.state == .waiting)
        #expect(h.engine.entry(waiting)?.state == .waiting)
        #expect(h.engine.entry(pausedByUser)?.state == .paused)
        #expect(h.engine.entry(finished)?.state == .downloaded)
        #expect(!exists(DownloadOwner.pausedBySignInURL(in: h.store)))
        #expect(relaunched.isReady(for: "user-1"))
    }

    @Test func aRejectedSessionThenADifferentPersonDeletes() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let assets = try await seedUserOne(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.sessionRejected()
        h.wifi.deliverCancellations()

        await owner.reachedServer(userID: "user-2", canWatch: true, client: nil)
        expectGone(h, assets: assets)
        #expect(h.wifi.started.count == 2)
    }

    @Test func switchServerAfterARejectionKeepsTheDownloadsForTheNextSignIn() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let assets = try await seedUserOne(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.sessionRejected()
        h.wifi.deliverCancellations()

        // Switch server on the sign-in screen: no one is signed in.
        await owner.signOut(isSignedIn: false, client: nil)
        for asset in assets {
            #expect(exists(asset))
        }
        #expect(try h.saved().count == 4)

        await owner.reachedServer(userID: "user-1", canWatch: true, client: nil)
        #expect(h.engine.entry(running)?.state == .waiting)
        #expect(h.engine.entry(waiting)?.state == .waiting)
        #expect(h.engine.entry(pausedByUser)?.state == .paused)
    }

    @Test func switchServerAfterARejectionThenAnotherServersAccountDeletes() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let assets = try await seedUserOne(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.sessionRejected()
        h.wifi.deliverCancellations()

        await owner.signOut(isSignedIn: false, client: nil)
        await owner.reachedServer(userID: "other-server-user", canWatch: true, client: nil)
        expectGone(h, assets: assets)
    }

    @Test func aSecondRejectionKeepsTheFirstOnesPausedList() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        _ = try await seedUserOne(h)
        let owner = DownloadOwner(engine: h.engine, homeDirectory: h.home)
        await owner.sessionRejected()
        await owner.sessionRejected()
        #expect(DownloadOwner.loadPausedBySignIn(in: h.store) == [running, waiting])
    }
}
#endif
