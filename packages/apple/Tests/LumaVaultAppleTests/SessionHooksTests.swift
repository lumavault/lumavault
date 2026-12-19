import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Testing

// The sign-out hook and the rejected-session notice an app may set. Without them the
// session behaves as before, which the other session tests check.
@Suite
struct SessionHooksTests {
    // A session with a saved sign-in, not yet bootstrapped.
    @MainActor private static func makeSession(
        rejectViewer: Bool = false
    ) throws -> (session: LumaVaultSession, store: InMemorySessionStore, cleanup: () -> Void) {
        let store = InMemorySessionStore()
        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            guard request.url?.path == "/api/rpc/lumavault.iam.v1.IamService/GetViewer" else {
                return StubResponse(status: 404)
            }
            if rejectViewer {
                return .connectError(code: "unauthenticated", message: "sign in required", status: 401)
            }
            var res = Lumavault_Iam_V1_GetViewerResponse()
            res.user.id = "u-1"
            res.role = .member
            return (try? .proto(res)) ?? StubResponse(status: 500)
        }
        let suite = "com.lumavault.tests.hooks.\(UUID().uuidString)"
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
            sessionToken: "tok-hooks"
        ))
        return (session, store, {
            stub.cleanup()
            defaults.removePersistentDomain(forName: suite)
        })
    }

    @Test(arguments: [false, true])
    @MainActor func theSignOutHookRunsBeforeTheTokenIsCleared(switchingServer: Bool) async throws {
        let (session, store, cleanup) = try Self.makeSession()
        defer { cleanup() }
        await session.bootstrap()
        guard case .signedIn = session.state else {
            Issue.record("Expected signedIn, got \(session.state)")
            return
        }
        var tokenDuringHook: String?
        var hadSessionDuringHook = false
        var rejections = 0
        session.beforeSignOut = {
            tokenDuringHook = try? store.loadSession()?.sessionToken
            hadSessionDuringHook = session.currentSession != nil
        }
        session.onSessionRejected = { rejections += 1 }

        if switchingServer {
            await session.switchServer()
            #expect(session.state == .needsServer)
        } else {
            await session.signOut()
            guard case .signedOut = session.state else {
                Issue.record("Expected signedOut, got \(session.state)")
                return
            }
        }
        #expect(tokenDuringHook == "tok-hooks")
        #expect(hadSessionDuringHook)
        #expect(try store.loadSession() == nil)
        #expect(rejections == 0)
    }

    @Test @MainActor func aRejectedSessionSendsTheNoticeAndSkipsTheSignOutHook() async throws {
        let (session, store, cleanup) = try Self.makeSession(rejectViewer: true)
        defer { cleanup() }
        var rejections = 0
        var signOuts = 0
        session.onSessionRejected = { rejections += 1 }
        session.beforeSignOut = { signOuts += 1 }

        await session.bootstrap()
        // A rejection at launch has no server shown yet, as before.
        #expect(session.state == .needsServer)
        #expect(rejections == 1)
        #expect(signOuts == 0)
        #expect(try store.loadSession() == nil)
        #expect(session.errorMessage == "Your session expired. Sign in again.")
    }
}
