import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import SwiftProtobuf
import Testing

@Suite
struct LumaVaultSessionTests {
    @Test @MainActor func connectDiscoversPortalAndSurfacesNeedsSetup() async throws {
        let needsSetup = LockedFlag(true)
        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            guard request.url?.path != "/healthz" else { return StubResponse(status: 404) }
            #expect(request.url?.path == "/api/rpc/lumavault.iam.v1.IamService/GetSetupStatus")
            var res = Lumavault_Iam_V1_GetSetupStatusResponse()
            res.needsSetup = needsSetup.get()
            res.portalURL = "https://portal.example.com/"
            return (try? .proto(res)) ?? StubResponse(status: 500)
        }
        defer { stub.cleanup() }

        let suite = "com.lumavault.tests.connect.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let session = LumaVaultSession(
            app: .cinema,
            store: InMemorySessionStore(),
            defaults: defaults,
            sessionConfiguration: stub.config,
            webAuthPresenter: FakeWebAuthPresenter()
        )

        await session.connect(serverAddress: "example.com")
        #expect(
            session.state == .needsSetup(
                ServerEndpoint(
                    apiURL: URL(string: "https://api.example.com")!,
                    portalURL: URL(string: "https://portal.example.com")!,
                    needsSetup: true
                )
            )
        )

        needsSetup.set(false)
        await session.connect(serverAddress: "example.com")
        #expect(
            session.state == .signedOut(
                ServerEndpoint(
                    apiURL: URL(string: "https://api.example.com")!,
                    portalURL: URL(string: "https://portal.example.com")!,
                    needsSetup: false
                )
            )
        )
    }

    @Test @MainActor func signsInThroughPortalPairingAndLoadsViewer() async throws {
        let store = InMemorySessionStore()
        let presenter = FakeWebAuthPresenter()
        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            switch request.url?.path {
            case "/api/rpc/lumavault.iam.v1.IamService/GetSetupStatus":
                var res = Lumavault_Iam_V1_GetSetupStatusResponse()
                res.needsSetup = false
                res.portalURL = "https://portal.example.com"
                return (try? .proto(res)) ?? StubResponse(status: 500)

            case "/api/rpc/lumavault.iam.v1.IamService/StartPairing":
                var res = Lumavault_Iam_V1_StartPairingResponse()
                res.pairingID = "pair-123"
                res.code = "AB23CD"
                res.deviceSecret = "secret-xyz"
                res.expiresAt = Google_Protobuf_Timestamp(date: Date().addingTimeInterval(600))
                res.pollIntervalSeconds = 5
                return (try? .proto(res)) ?? StubResponse(status: 500)

            case "/api/rpc/lumavault.iam.v1.IamService/PollPairing":
                var res = Lumavault_Iam_V1_PollPairingResponse()
                res.status = .approved
                res.sessionToken = "bearer-tok-1"
                return (try? .proto(res)) ?? StubResponse(status: 500)

            case "/api/rpc/lumavault.iam.v1.IamService/GetViewer":
                #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer bearer-tok-1")
                var res = Lumavault_Iam_V1_GetViewerResponse()
                res.user.id = "u-1"
                res.user.name = "Ada"
                res.user.email = "ada@example.com"
                res.household.id = "h-1"
                res.household.name = "Home"
                res.household.allowance.enabledApps = [.cinema]
                res.role = .member
                return (try? .proto(res)) ?? StubResponse(status: 500)

            default:
                return StubResponse(status: 404)
            }
        }
        defer { stub.cleanup() }

        let suite = "com.lumavault.tests.signin.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let session = LumaVaultSession(
            app: .cinema,
            store: store,
            defaults: defaults,
            sessionConfiguration: stub.config,
            webAuthPresenter: presenter
        )

        await session.connect(serverAddress: "example.com")
        await session.signInWithPortal(deviceName: "Test iPhone")

        #expect(presenter.startedURLs.map(\.absoluteString) == ["https://portal.example.com/pair?code=AB23CD&app=cinema"])
        #expect(presenter.startedSchemes == ["lumavault-cinema"])
        #expect(try store.loadPendingPairing() == nil)
        #expect(try store.loadSession()?.sessionToken == "bearer-tok-1")

        let viewer = try #require(session.currentViewer)
        #expect(viewer.user.email == "ada@example.com")
        #expect(viewer.hasAccess(to: .cinema) == true)
        #expect(viewer.hasAccess(to: .photos) == false)
    }

    @Test @MainActor func startsDeviceCodePairingWithoutBrowserAndPollsUntilApproved() async throws {
        let store = InMemorySessionStore()
        let presenter = FakeWebAuthPresenter()
        let pollAttempts = LockedCounter()
        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            switch request.url?.path {
            case "/api/rpc/lumavault.iam.v1.IamService/GetSetupStatus":
                var res = Lumavault_Iam_V1_GetSetupStatusResponse()
                res.needsSetup = false
                res.portalURL = "https://portal.example.com"
                return (try? .proto(res)) ?? StubResponse(status: 500)

            case "/api/rpc/lumavault.iam.v1.IamService/StartPairing":
                var res = Lumavault_Iam_V1_StartPairingResponse()
                res.pairingID = "pair-tv-1"
                res.code = "TV78XY"
                res.deviceSecret = "tv-secret"
                res.expiresAt = Google_Protobuf_Timestamp(date: Date().addingTimeInterval(600))
                res.pollIntervalSeconds = 3
                return (try? .proto(res)) ?? StubResponse(status: 500)

            case "/api/rpc/lumavault.iam.v1.IamService/PollPairing":
                let attempt = pollAttempts.increment()
                var res = Lumavault_Iam_V1_PollPairingResponse()
                if attempt == 1 {
                    res.status = .pending
                } else {
                    res.status = .approved
                    res.sessionToken = "tv-bearer-tok"
                }
                return (try? .proto(res)) ?? StubResponse(status: 500)

            case "/api/rpc/lumavault.iam.v1.IamService/GetViewer":
                var res = Lumavault_Iam_V1_GetViewerResponse()
                res.user.id = "u-tv"
                res.user.email = "tv@example.com"
                res.household.id = "h-1"
                res.household.name = "Living Room"
                res.household.allowance.enabledApps = [.cinema]
                res.role = .member
                return (try? .proto(res)) ?? StubResponse(status: 500)

            default:
                return StubResponse(status: 404)
            }
        }
        defer { stub.cleanup() }

        let suite = "com.lumavault.tests.tvpair.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let session = LumaVaultSession(
            app: .cinema,
            store: store,
            defaults: defaults,
            sessionConfiguration: stub.config,
            webAuthPresenter: presenter
        )

        await session.connect(serverAddress: "example.com")
        await session.startDevicePairing(deviceName: "Living Room Apple TV")

        #expect(presenter.startedURLs.isEmpty)
        #expect(session.pendingPairingPollInterval == 3)
        if case .signingIn(_, let code) = session.state {
            #expect(code == "TV78XY")
        } else {
            Issue.record("Expected signingIn state after startDevicePairing")
        }

        await session.pollPendingPairing()
        if case .signingIn(_, let code) = session.state {
            #expect(code == "TV78XY")
        } else {
            Issue.record("Expected pending poll to stay in signingIn state")
        }

        await session.pollPendingPairing()
        #expect(try store.loadSession()?.sessionToken == "tv-bearer-tok")
        #expect(session.currentViewer?.user.email == "tv@example.com")
    }

    @Test @MainActor func magicLinkDeepLinkCancelsAuthSheetAndCompletesPersistedPairing() async throws {
        let pending = PendingPairing(
            pairingID: "pair-magic",
            deviceSecret: "secret-magic",
            code: "EF45GH",
            apiURL: URL(string: "https://api.example.com")!,
            portalURL: URL(string: "https://portal.example.com")!,
            expiresAt: Date().addingTimeInterval(600),
            pollIntervalSeconds: 5
        )
        let store = InMemorySessionStore(pendingPairing: pending)
        let presenter = FakeWebAuthPresenter()

        let pollCount = LockedCounter()
        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            switch request.url?.path {
            case "/api/rpc/lumavault.iam.v1.IamService/PollPairing":
                pollCount.increment()
                var res = Lumavault_Iam_V1_PollPairingResponse()
                res.status = .approved
                res.sessionToken = "magic-bearer-tok"
                return (try? .proto(res)) ?? StubResponse(status: 500)

            case "/api/rpc/lumavault.iam.v1.IamService/GetViewer":
                var res = Lumavault_Iam_V1_GetViewerResponse()
                res.user.id = "u-admin"
                res.user.email = "admin@example.com"
                res.user.isSuperAdmin = true
                return (try? .proto(res)) ?? StubResponse(status: 500)

            default:
                return StubResponse(status: 404)
            }
        }
        defer { stub.cleanup() }

        let suite = "com.lumavault.tests.magic.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.set(true, forKey: "com.lumavault.apple.hasLaunched")
        defer { defaults.removePersistentDomain(forName: suite) }

        let session = LumaVaultSession(
            app: .cinema,
            store: store,
            defaults: defaults,
            sessionConfiguration: stub.config,
            webAuthPresenter: presenter
        )

        await session.handleOpenURL(URL(string: "lumavault-cinema://paired")!)
        #expect(presenter.cancelCount == 1)
        #expect(pollCount.get() == 1)
        #expect(try store.loadSession()?.sessionToken == "magic-bearer-tok")

        // Verify Super-Admin without household matches requireApp defaults.
        let viewer = try #require(session.currentViewer)
        #expect(viewer.hasAccess(to: .cinema) == false)
        #expect(viewer.hasAccess(to: .cinema, allowSuperAdminWithoutHousehold: true) == true)
        #expect(viewer.hasAccess(to: .photos) == false)
    }

    @Test func pairingCoordinatorSerializesConcurrentPollsIntoSingleRequest() async throws {
        let pending = PendingPairing(
            pairingID: "pair-race",
            deviceSecret: "secret-race",
            code: "JK67LM",
            apiURL: URL(string: "https://api.example.com")!,
            portalURL: URL(string: "https://portal.example.com")!,
            expiresAt: Date().addingTimeInterval(600),
            pollIntervalSeconds: 5
        )
        let store = InMemorySessionStore(pendingPairing: pending)
        let pollCalls = LockedCounter()

        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            #expect(request.url?.path == "/api/rpc/lumavault.iam.v1.IamService/PollPairing")
            let call = pollCalls.increment()
            Thread.sleep(forTimeInterval: 0.05)
            var res = Lumavault_Iam_V1_PollPairingResponse()
            if call == 1 {
                res.status = .approved
                res.sessionToken = "once-only-token"
            } else {
                res.status = .expired
            }
            return (try? .proto(res)) ?? StubResponse(status: 500)
        }
        defer { stub.cleanup() }

        let coordinator = PairingCoordinator(
            store: store,
            clientFactory: APIClientFactory(sessionConfiguration: stub.config)
        )

        async let first = coordinator.pollOnce()
        async let second = coordinator.pollOnce()
        let (a, b) = try await (first, second)

        #expect(pollCalls.get() == 1)
        if case .approved(let s1) = a, case .approved(let s2) = b {
            #expect(s1.sessionToken == "once-only-token")
            #expect(s2.sessionToken == "once-only-token")
        } else {
            Issue.record("Expected both coalesced callers to receive the approved session")
        }
    }

    @Test @MainActor func healthMonitorMovesToConnectionErrorAndAutoRecovers() async throws {
        let saved = StoredSession(
            apiURL: URL(string: "https://api.example.com")!,
            portalURL: URL(string: "https://portal.example.com")!,
            sessionToken: "tok-health"
        )
        let store = InMemorySessionStore()
        let healthCalls = LockedCounter()
        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            switch request.url?.path {
            case "/api/rpc/lumavault.iam.v1.IamService/GetViewer":
                var res = Lumavault_Iam_V1_GetViewerResponse()
                res.user.id = "u-1"
                res.user.name = "Ada"
                res.user.email = "ada@example.com"
                res.household.id = "h-1"
                res.household.name = "Home"
                res.household.allowance.enabledApps = [.cinema]
                res.role = .member
                return (try? .proto(res)) ?? StubResponse(status: 500)

            case "/healthz":
                let n = healthCalls.increment()
                // Call 1 is the launch check. Call 2 fails transiently, call 3 succeeds (no outage).
                // Calls 4 and 5 both return a Cloudflare 530 HTML page (confirmed outage).
                // Call 6+ returns 200 ok (auto-recovery).
                if n == 2 || n == 4 || n == 5 {
                    return StubResponse(
                        status: 530,
                        headers: ["Content-Type": "text/html"],
                        body: Data("<!DOCTYPE html><html><script>cf</script></html>".utf8)
                    )
                }
                return StubResponse(
                    status: 200,
                    headers: ["Content-Type": "application/json"],
                    body: Data("{\"status\":\"ok\"}".utf8)
                )

            default:
                return StubResponse(status: 404)
            }
        }
        defer { stub.cleanup() }

        let suite = "com.lumavault.tests.health.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let session = LumaVaultSession(
            app: .cinema,
            store: store,
            defaults: defaults,
            sessionConfiguration: stub.config,
            webAuthPresenter: FakeWebAuthPresenter()
        )
        try store.saveSession(saved)
        await session.bootstrap()
        guard case .signedIn = session.state else {
            Issue.record("Expected initial signedIn state")
            return
        }

        let monitorTask = Task {
            await session.monitorServerHealth(
                interval: .milliseconds(25),
                retryDelay: .milliseconds(10),
                timeout: 2.0
            )
        }
        defer { monitorTask.cancel() }

        // Wait for the confirmed outage on calls 4 & 5.
        var sawConnectionError = false
        for _ in 0..<40 {
            if case .connectionError(_, let message) = session.state {
                #expect(!message.contains("<script"))
                #expect(message.contains("Could not reach the server"))
                sawConnectionError = true
                break
            }
            try await Task.sleep(for: .milliseconds(15))
        }
        #expect(sawConnectionError == true)

        // Wait for call 6+ to auto-recover back to .signedIn.
        var recovered = false
        for _ in 0..<40 {
            if case .signedIn = session.state {
                recovered = true
                break
            }
            try await Task.sleep(for: .milliseconds(15))
        }
        #expect(recovered == true)
    }

    // The delay for each GetViewer call, by its 1-based number.
    @MainActor private static func makeSlowViewerSession(
        delay: @escaping @Sendable (Int) -> TimeInterval
    ) throws -> (session: LumaVaultSession, cleanup: () -> Void) {
        let store = InMemorySessionStore()
        let calls = LockedCounter()
        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            guard request.url?.path == "/api/rpc/lumavault.iam.v1.IamService/GetViewer" else {
                return StubResponse(status: 404)
            }
            var res = Lumavault_Iam_V1_GetViewerResponse()
            res.user.id = "u-1"
            res.role = .member
            var reply = (try? StubResponse.proto(res)) ?? StubResponse(status: 500)
            reply.delay = delay(calls.increment())
            return reply
        }
        let suite = "com.lumavault.tests.timeout.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let session = LumaVaultSession(
            app: .cinema,
            store: store,
            defaults: defaults,
            sessionConfiguration: stub.config,
            webAuthPresenter: FakeWebAuthPresenter()
        )
        // Saved after init, since the reinstall guard clears the store on a first launch.
        try store.saveSession(StoredSession(
            apiURL: URL(string: "https://api.example.com")!,
            portalURL: URL(string: "https://portal.example.com")!,
            sessionToken: "tok-slow"
        ))
        return (session, {
            stub.cleanup()
            defaults.removePersistentDomain(forName: suite)
        })
    }

    @Test @MainActor func launchViewerTimeoutShowsTheConnectionErrorWhenTheServerIsSlow() async throws {
        let (session, cleanup) = try Self.makeSlowViewerSession { _ in 2 }
        defer { cleanup() }

        let started = Date()
        await session.bootstrap(viewerTimeout: .milliseconds(200))

        #expect(Date().timeIntervalSince(started) < 1.5)
        guard case .connectionError(_, let message) = session.state else {
            Issue.record("Expected connectionError, got \(session.state)")
            return
        }
        #expect(message.contains("Could not reach the server"))
    }

    @Test @MainActor func launchWithoutATimeoutWaitsForTheServer() async throws {
        let (session, cleanup) = try Self.makeSlowViewerSession { _ in 0.5 }
        defer { cleanup() }

        await session.bootstrap()

        guard case .signedIn(_, let viewer) = session.state else {
            Issue.record("Expected signedIn, got \(session.state)")
            return
        }
        #expect(viewer.user.id == "u-1")
    }

    @Test @MainActor func signingOutWhileTheViewerCheckWaitsStaysSignedOut() async throws {
        let (session, cleanup) = try Self.makeSlowViewerSession { _ in 0.6 }
        defer { cleanup() }

        let launch = Task { await session.bootstrap(viewerTimeout: .milliseconds(300)) }
        try await Task.sleep(for: .milliseconds(50))
        await session.signOut()
        await launch.value

        // Signing out from the launch screen has no server to return to.
        #expect(session.state == .needsServer)
    }

    @Test @MainActor func aTimedOutRefreshLeavesASignedInSessionAlone() async throws {
        let (session, cleanup) = try Self.makeSlowViewerSession { call in call == 1 ? 0 : 2 }
        defer { cleanup() }
        await session.bootstrap()
        guard case .signedIn = session.state else {
            Issue.record("Expected signedIn, got \(session.state)")
            return
        }

        await session.refreshViewer(timeout: .milliseconds(200))

        guard case .signedIn = session.state else {
            Issue.record("Expected signedIn after the timeout, got \(session.state)")
            return
        }
    }

    @Test @MainActor func viewerTimeoutKeepsAnAnswerThatArrivesInTime() async throws {
        let (session, cleanup) = try Self.makeSlowViewerSession { _ in 0 }
        defer { cleanup() }

        await session.bootstrap(viewerTimeout: .seconds(3))

        guard case .signedIn = session.state else {
            Issue.record("Expected signedIn, got \(session.state)")
            return
        }
    }
}

private final class LockedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Bool

    init(_ value: Bool) { self.value = value }
    func get() -> Bool { lock.withLock { value } }
    func set(_ newValue: Bool) { lock.withLock { value = newValue } }
}

private final class LockedCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0

    @discardableResult
    func increment() -> Int {
        lock.withLock {
            value += 1
            return value
        }
    }

    func get() -> Int { lock.withLock { value } }
}
