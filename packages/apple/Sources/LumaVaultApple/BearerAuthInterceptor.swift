import Connect
import Foundation

// Thread-safe holder for the active Bearer token read by the auth interceptor.
public final class BearerTokenBox: @unchecked Sendable {
    private let lock = NSLock()
    private var token: String?

    public init(_ token: String? = nil) {
        self.token = token
    }

    public func current() -> String? {
        lock.withLock { token }
    }

    public func set(_ newValue: String?) {
        lock.withLock { token = newValue }
    }

    // Clears the token only when it still matches rejectedToken, preventing stale in-flight
    // responses from wiping a newer sign-in.
    @discardableResult
    public func clearIfMatching(_ rejectedToken: String) -> Bool {
        lock.withLock {
            guard token == rejectedToken else {
                return false
            }
            token = nil
            return true
        }
    }
}

// Per-request Connect-Swift interceptor that injects the Bearer token and reports
// Code.unauthenticated with the exact token that was rejected.
final class BearerAuthInterceptor: UnaryInterceptor, @unchecked Sendable {
    private let tokenBox: BearerTokenBox
    private let onUnauthenticated: @Sendable (String) -> Void
    private let lock = NSLock()
    private var sentToken: String?

    init(
        tokenBox: BearerTokenBox,
        onUnauthenticated: @escaping @Sendable (String) -> Void
    ) {
        self.tokenBox = tokenBox
        self.onUnauthenticated = onUnauthenticated
    }

    @Sendable
    func handleUnaryRequest<Message: ProtobufMessage>(
        _ request: HTTPRequest<Message>,
        proceed: @escaping @Sendable (Result<HTTPRequest<Message>, ConnectError>) -> Void
    ) {
        guard let token = tokenBox.current(), !token.isEmpty else {
            proceed(.success(request))
            return
        }

        lock.withLock { sentToken = token }

        var headers = request.headers
        headers["Authorization"] = ["Bearer \(token)"]
        let updated = HTTPRequest(
            url: request.url,
            headers: headers,
            message: request.message,
            method: request.method,
            trailers: request.trailers,
            idempotencyLevel: request.idempotencyLevel
        )
        proceed(.success(updated))
    }

    @Sendable
    func handleUnaryResponse<Message: ProtobufMessage>(
        _ response: ResponseMessage<Message>,
        proceed: @escaping @Sendable (ResponseMessage<Message>) -> Void
    ) {
        if case .failure(let error) = response.result,
           error.code == .unauthenticated,
           let rejected = lock.withLock({ sentToken }) {
            onUnauthenticated(rejected)
        }
        proceed(response)
    }
}
