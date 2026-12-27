import CinemaCore
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Testing

@Suite
struct CinemaSharedTests {
    @Test func artCacheKeyStripsRotatingTokenQueryParameters() {
        let first = SignedArtCacheKey.cacheKey(
            for: "https://storage.example.com/v1/stream/obj-123?token=lv1.abc.sig1"
        )
        let second = SignedArtCacheKey.cacheKey(
            for: "https://STORAGE.EXAMPLE.COM/v1/stream/obj-123?token=lv1.def.sig2#frag"
        )
        #expect(first == "https://storage.example.com/v1/stream/obj-123")
        #expect(first == second)
        #expect(SignedArtCacheKey.cacheKey(for: "") == nil)
        #expect(SignedArtCacheKey.cacheKey(for: "ftp://example.com/art") == nil)
    }

    @Test func artLoaderReusesCachedBytesWhenTicketRotates() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("lumavault-art-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let stub = ArtStubURLProtocol.makeSessionConfiguration { _ in
            Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A])
        }
        defer { stub.cleanup() }

        let loader = SignedArtLoader(sessionConfiguration: stub.config, diskDirectory: tempDir)
        let first = await loader.loadData(for: "https://storage.example.com/v1/stream/poster-1?token=t1")
        let second = await loader.loadData(for: "https://storage.example.com/v1/stream/poster-1?token=t2")

        #expect(first == Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A]))
        #expect(second == first)
        #expect(stub.requestCount() == 1)
    }

    @Test func formattingAndProgressMathMatchCinemaRules() {
        #expect(CinemaFormatting.runtime(minutes: 0) == "")
        #expect(CinemaFormatting.runtime(minutes: 45) == "45m")
        #expect(CinemaFormatting.runtime(minutes: 120) == "2h")
        #expect(CinemaFormatting.runtime(minutes: 134) == "2h 14m")
        #expect(CinemaFormatting.episodeCode(season: 2, episode: 7) == "S2 E7")
        #expect(CinemaFormatting.episodeCount(1) == "1 episode")
        #expect(CinemaFormatting.episodeCount(10) == "10 episodes")
        #expect(CinemaFormatting.timestamp(milliseconds: 5_045_000) == "1:24:05")
        #expect(CinemaFormatting.timestamp(milliseconds: 754_000) == "12:34")

        var inProgress = Lumavault_Cinema_V1_WatchProgress()
        inProgress.positionMs = 30_000
        inProgress.durationMs = 120_000
        inProgress.finished = false
        #expect(CinemaFormatting.progressFraction(for: inProgress) == 0.25)
        #expect(CinemaFormatting.canResume(inProgress) == true)

        var finished = inProgress
        finished.finished = true
        #expect(CinemaFormatting.progressFraction(for: finished) == 1.0)
        #expect(CinemaFormatting.canResume(finished) == false)
        #expect(CinemaFormatting.canResume(nil) == false)
    }

    @Test func cinemaAccessAllowsEnabledHouseholdsAndSuperAdminsWithoutHousehold() {
        var memberUser = Lumavault_Iam_V1_User()
        memberUser.id = "u-1"
        memberUser.isSuperAdmin = false

        var enabledHousehold = Lumavault_Iam_V1_Household()
        enabledHousehold.allowance.enabledApps = [.cinema]

        var disabledHousehold = Lumavault_Iam_V1_Household()
        disabledHousehold.allowance.enabledApps = [.photos]

        #expect(CinemaAccess.canWatch(ViewerInfo(user: memberUser, household: enabledHousehold, role: .member)) == true)
        #expect(CinemaAccess.canWatch(ViewerInfo(user: memberUser, household: disabledHousehold, role: .member)) == false)
        #expect(CinemaAccess.canWatch(ViewerInfo(user: memberUser, household: nil, role: .unspecified)) == false)

        var superAdmin = Lumavault_Iam_V1_User()
        superAdmin.id = "u-admin"
        superAdmin.isSuperAdmin = true
        #expect(CinemaAccess.canWatch(ViewerInfo(user: superAdmin, household: nil, role: .unspecified)) == true)
    }

    @Test @MainActor func routerSwitchesBrowseSegmentAndIncrementsRevisionAfterPlayback() {
        let router = CinemaRouter()
        router.openBrowse(.series)
        #expect(router.selectedTab == .browse)
        #expect(router.browseSegment == .series)

        router.play(.movie(id: "m-1"))
        #expect(router.activePlayback == .movie(id: "m-1"))
        #expect(router.isPlayerPresented == true)

        router.hidePlayerUIForPictureInPicture()
        #expect(router.activePlayback == .movie(id: "m-1"))
        #expect(router.isPlayerPresented == false)

        router.presentExistingPlayer()
        #expect(router.isPlayerPresented == true)

        router.finishPlayback()
        #expect(router.activePlayback == nil)
        #expect(router.isPlayerPresented == false)
        #expect(router.playbackRevision == 1)
    }

    @Test @MainActor func routerStartsFromTheBeginningOnlyForThePlaybackAskedThatWay() {
        let router = CinemaRouter()
        router.play(.movie(id: "m-1"), fromBeginning: true)
        #expect(router.playsFromBeginning == true)

        router.finishPlayback()
        #expect(router.playsFromBeginning == false)

        router.play(.movie(id: "m-1"), fromBeginning: true)
        router.play(.movie(id: "m-2"))
        #expect(router.playsFromBeginning == false)
    }

    @Test @MainActor func routerOpensATitleOnHomeFromATabWithoutTitlePages() {
        let router = CinemaRouter()
        router.selectedTab = .browse
        router.open(.movie(id: "m-1"))
        #expect(router.browsePath == [.movie(id: "m-1")])
        #expect(router.selectedTab == .browse)

        router.selectedTab = .downloads
        router.open(.series(id: "s-1"))
        #expect(router.selectedTab == .home)
        #expect(router.homePath == [.series(id: "s-1")])
    }

    @Test @MainActor func routerRevisionMovesWhenACardChangesATitle() {
        let router = CinemaRouter()
        router.noteTitleStateChanged()
        #expect(router.playbackRevision == 1)
    }
}

private final class ArtStubURLProtocol: URLProtocol {
    typealias Handler = @Sendable (URLRequest) -> Data

    private static let headerName = "X-Cinema-Art-Stub-ID"
    private static let lock = NSLock()
    nonisolated(unsafe) private static var handlers: [String: (Handler, () -> Void)] = [:]

    static func makeSessionConfiguration(
        handler: @escaping Handler
    ) -> (config: URLSessionConfiguration, requestCount: @Sendable () -> Int, cleanup: () -> Void) {
        let id = UUID().uuidString
        let counter = CounterBox()
        lock.withLock {
            handlers[id] = (handler, { counter.increment() })
        }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ArtStubURLProtocol.self]
        config.httpAdditionalHeaders = [headerName: id]
        return (
            config,
            { counter.value() },
            { lock.withLock { _ = handlers.removeValue(forKey: id) } }
        )
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let id = request.value(forHTTPHeaderField: Self.headerName)
        let entry = id.flatMap { key in Self.lock.withLock { Self.handlers[key] } }
        entry?.1()
        let data = entry?.0(request) ?? Data()
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "image/png"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class CounterBox: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    func increment() { lock.withLock { count += 1 } }
    func value() -> Int { lock.withLock { count } }
}
