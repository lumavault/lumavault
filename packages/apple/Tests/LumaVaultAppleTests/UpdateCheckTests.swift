import Foundation
@testable import LumaVaultApple
import LumaVaultSDK
import Testing

// What the fake server says, changeable while a test runs.
private final class FakeServer: @unchecked Sendable {
    private let lock = NSLock()
    private var health: StubResponse
    private var viewer: StubResponse

    init() throws {
        health = Self.healthReply(oldest: nil)
        viewer = try Self.viewerReply()
    }

    static func healthReply(oldest: String?) -> StubResponse {
        let extra = oldest.map { ",\"oldestAppVersion\":\"\($0)\"" } ?? ""
        return StubResponse(body: Data("{\"status\":\"ok\"\(extra)}".utf8))
    }

    static func viewerReply() throws -> StubResponse {
        var res = Lumavault_Iam_V1_GetViewerResponse()
        res.user.id = "u-1"
        res.role = .member
        return try .proto(res)
    }

    func setHealth(_ reply: StubResponse) { lock.withLock { health = reply } }
    func setViewer(_ reply: StubResponse) { lock.withLock { viewer = reply } }

    func reply(to request: URLRequest) -> StubResponse {
        switch request.url?.path {
        case "/healthz":
            return lock.withLock { health }
        case "/api/rpc/lumavault.iam.v1.IamService/GetViewer":
            return lock.withLock { viewer }
        default:
            return StubResponse(status: 404)
        }
    }
}

@Suite
@MainActor
struct UpdateCheckTests {
    private static let down = StubResponse(status: 530, body: Data("<html></html>".utf8))

    // A session whose saved sign-in makes bootstrap load the viewer.
    private static func makeSession(
        appVersion: String?,
        server: FakeServer,
        isSignedIn: Bool = true
    ) throws -> (session: LumaVaultSession, cleanup: () -> Void) {
        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in server.reply(to: request) }
        let suite = "com.lumavault.tests.update.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let store = InMemorySessionStore()
        let session = LumaVaultSession(
            app: .cinema,
            appVersion: appVersion,
            store: store,
            defaults: defaults,
            sessionConfiguration: stub.config,
            webAuthPresenter: FakeWebAuthPresenter()
        )
        if isSignedIn {
            // Saved after init, since the reinstall guard clears the store on a first launch.
            try store.saveSession(StoredSession(
                apiURL: URL(string: "https://api.example.com")!,
                portalURL: URL(string: "https://portal.example.com")!,
                sessionToken: "tok"
            ))
        }
        return (session, {
            stub.cleanup()
            defaults.removePersistentDomain(forName: suite)
        })
    }

    private static func waitUntil(_ condition: () -> Bool) async throws -> Bool {
        for _ in 0..<200 {
            if condition() { return true }
            try await Task.sleep(for: .milliseconds(10))
        }
        return condition()
    }

    // A v0.3 server supports v0.2 and newer.
    @Test(arguments: [
        ("0.3.0", false),
        ("0.2.0", false),
        ("0.2.4", false),
        ("0.1.0", true),
        ("0.1.9", true),
        ("0.10.0", false),
        ("1.0.0", false),
    ])
    func launchComparesTheAppWithTheOldestSupportedVersion(app: String, needsUpdate: Bool) async throws {
        let server = try FakeServer()
        server.setHealth(FakeServer.healthReply(oldest: "0.2.0"))
        let (session, cleanup) = try Self.makeSession(appVersion: app, server: server)
        defer { cleanup() }

        await session.bootstrap()

        #expect(session.needsUpdate == needsUpdate)
        #expect(session.currentViewer != nil)
    }

    @Test(arguments: [nil, "", "soon", "0.2", "0.2.0.1", "0..2"])
    func anOldestVersionItCannotReadCountsAsSupported(oldest: String?) async throws {
        let server = try FakeServer()
        server.setHealth(FakeServer.healthReply(oldest: oldest))
        let (session, cleanup) = try Self.makeSession(appVersion: "0.1.0", server: server)
        defer { cleanup() }

        await session.bootstrap()

        #expect(!session.needsUpdate)
    }

    @Test func anAppWithoutAVersionIsNeverAskedToUpdate() async throws {
        let server = try FakeServer()
        server.setHealth(FakeServer.healthReply(oldest: "0.2.0"))
        let (session, cleanup) = try Self.makeSession(appVersion: nil, server: server)
        defer { cleanup() }

        await session.bootstrap()

        #expect(!session.needsUpdate)
    }

    @Test func anUnreachableServerAtLaunchShowsTheConnectionErrorOnly() async throws {
        let server = try FakeServer()
        server.setHealth(Self.down)
        server.setViewer(Self.down)
        let (session, cleanup) = try Self.makeSession(appVersion: "0.1.0", server: server)
        defer { cleanup() }

        await session.bootstrap()

        #expect(!session.needsUpdate)
        guard case .connectionError = session.state else {
            Issue.record("Expected connectionError, got \(session.state)")
            return
        }
    }

    // An old app may not understand the new server's other replies.
    @Test func aFailingViewerCallStillAsksToUpdate() async throws {
        let server = try FakeServer()
        server.setHealth(FakeServer.healthReply(oldest: "0.2.0"))
        server.setViewer(.connectError(code: "unimplemented", message: "no such method", status: 404))
        let (session, cleanup) = try Self.makeSession(appVersion: "0.1.0", server: server)
        defer { cleanup() }

        await session.bootstrap()

        #expect(session.needsUpdate)
    }

    @Test func connectingAnOldAppAsksToUpdateAndSwitchServerClearsIt() async throws {
        let server = try FakeServer()
        server.setHealth(FakeServer.healthReply(oldest: "0.2.0"))
        let (session, cleanup) = try Self.makeSession(appVersion: "0.1.0", server: server, isSignedIn: false)
        defer { cleanup() }

        await session.bootstrap()
        #expect(!session.needsUpdate)
        // GetSetupStatus answers 404 here, as a renamed call would.
        await session.connect(serverAddress: "example.com")
        #expect(session.needsUpdate)

        await session.switchServer()
        #expect(!session.needsUpdate)
        #expect(session.state == .needsServer)
    }

    @Test func returningToTheAppChecksAgain() async throws {
        let server = try FakeServer()
        server.setHealth(FakeServer.healthReply(oldest: "0.1.0"))
        let (session, cleanup) = try Self.makeSession(appVersion: "0.1.0", server: server)
        defer { cleanup() }
        await session.bootstrap()
        #expect(!session.needsUpdate)

        server.setHealth(FakeServer.healthReply(oldest: "0.2.0"))
        await session.handleSceneActive()
        #expect(session.needsUpdate)

        // No answer leaves what the server last said.
        server.setHealth(Self.down)
        await session.handleSceneActive()
        #expect(session.needsUpdate)
    }

    @Test func theHealthMonitorNoticesAnUpgradeAndARollback() async throws {
        let server = try FakeServer()
        server.setHealth(FakeServer.healthReply(oldest: "0.1.0"))
        let (session, cleanup) = try Self.makeSession(appVersion: "0.1.0", server: server)
        defer { cleanup() }
        await session.bootstrap()
        let monitor = Task { await session.monitorServerHealth(interval: .milliseconds(10)) }
        defer { monitor.cancel() }

        server.setHealth(FakeServer.healthReply(oldest: "0.2.0"))
        #expect(try await Self.waitUntil { session.needsUpdate })
        #expect(session.currentViewer != nil)

        server.setHealth(FakeServer.healthReply(oldest: "0.1.0"))
        #expect(try await Self.waitUntil { !session.needsUpdate })
    }
}
