import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Testing

@Suite
struct BearerAuthAndSignOutTests {
    @Test func disablesCookiesOnHTTPConfiguration() {
        let config = AppleHTTP.makeCookieFreeConfiguration()
        #expect(config.httpShouldSetCookies == false)
        #expect(config.httpCookieAcceptPolicy == .never)
        #expect(config.httpCookieStorage == nil)
    }

    @Test func injectsBearerHeaderAndGuardsStaleTokenOnUnauthenticated() async throws {
        let tokenBox = BearerTokenBox("token-old")
        let capturedHeaders = LockedArray<String?>()
        let clearedTokens = LockedArray<String>()

        let stub = StubURLProtocol.makeSessionConfiguration { request, _ in
            capturedHeaders.append(request.value(forHTTPHeaderField: "Authorization"))
            return .connectError(code: "unauthenticated", message: "sign in required", status: 401)
        }
        defer { stub.cleanup() }

        let factory = APIClientFactory(sessionConfiguration: stub.config)
        let iam = factory.makeIamClient(
            apiURL: URL(string: "https://api.example.com")!,
            tokenBox: tokenBox,
            onUnauthenticated: { rejected in
                if tokenBox.clearIfMatching(rejected) {
                    clearedTokens.append(rejected)
                }
            }
        )

        // Matching token is cleared on Code.unauthenticated.
        let first = await iam.getViewer(request: Lumavault_Iam_V1_GetViewerRequest(), headers: [:])
        #expect(first.error?.code == .unauthenticated)
        #expect(capturedHeaders.values() == ["Bearer token-old"])
        #expect(clearedTokens.values() == ["token-old"])
        #expect(tokenBox.current() == nil)

        // If the token rotated before an older failure arrived, clearIfMatching refuses to wipe the new one.
        tokenBox.set("token-new")
        #expect(tokenBox.clearIfMatching("token-old") == false)
        #expect(tokenBox.current() == "token-new")
    }

    @Test func revokesBearerSessionWithJSONBodyAndNoOriginOrCookies() async throws {
        let captured = LockedRequestBox()
        let stub = StubURLProtocol.makeSessionConfiguration { request, body in
            captured.set(request: request, body: body)
            return StubResponse(
                status: 200,
                headers: ["Content-Type": "application/json"],
                body: Data("{\"success\":true}".utf8)
            )
        }
        defer { stub.cleanup() }

        await AppleHTTP.revokeBearerSession(
            apiURL: URL(string: "https://api.example.com")!,
            token: "tok-revoke",
            sessionConfiguration: stub.config
        )

        let recorded = try #require(captured.get())
        #expect(recorded.url == "https://api.example.com/api/auth/sign-out")
        #expect(recorded.method == "POST")
        #expect(recorded.authorization == "Bearer tok-revoke")
        #expect(recorded.contentType == "application/json")
        #expect(recorded.origin == nil)
        #expect(recorded.cookie == nil)
        #expect(recorded.body == "{}")
    }
}

private final class LockedArray<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [T] = []

    func append(_ value: T) {
        lock.withLock { items.append(value) }
    }

    func values() -> [T] {
        lock.withLock { items }
    }
}

private struct RecordedSignOut: Sendable {
    let url: String
    let method: String
    let authorization: String?
    let contentType: String?
    let origin: String?
    let cookie: String?
    let body: String
}

private final class LockedRequestBox: @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: RecordedSignOut?

    func set(request: URLRequest, body: Data?) {
        let value = RecordedSignOut(
            url: request.url?.absoluteString ?? "",
            method: request.httpMethod ?? "",
            authorization: request.value(forHTTPHeaderField: "Authorization"),
            contentType: request.value(forHTTPHeaderField: "Content-Type"),
            origin: request.value(forHTTPHeaderField: "Origin"),
            cookie: request.value(forHTTPHeaderField: "Cookie"),
            body: body.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        )
        lock.withLock { recorded = value }
    }

    func get() -> RecordedSignOut? {
        lock.withLock { recorded }
    }
}
