import Connect
import Foundation
import LumaVaultApple
import SwiftProtobuf

struct StubResponse: Sendable {
    let status: Int
    let headers: [String: String]
    let body: Data
    // Seconds before the reply goes out, without blocking the shared URL loading thread.
    var delay: TimeInterval = 0

    init(status: Int = 200, headers: [String: String] = [:], body: Data = Data()) {
        self.status = status
        self.headers = headers
        self.body = body
    }

    static func proto<M: SwiftProtobuf.Message>(_ message: M) throws -> StubResponse {
        StubResponse(
            status: 200,
            headers: ["Content-Type": "application/proto"],
            body: try message.serializedData()
        )
    }

    static func connectError(code: String, message: String, status: Int) -> StubResponse {
        let json = "{\"code\":\"\(code)\",\"message\":\"\(message)\"}"
        return StubResponse(
            status: status,
            headers: ["Content-Type": "application/json"],
            body: Data(json.utf8)
        )
    }
}

final class StubURLProtocol: URLProtocol {
    typealias Handler = @Sendable (URLRequest, Data?) -> StubResponse

    private static let headerName = "X-LumaVault-Test-Stub-ID"
    private static let lock = NSLock()
    nonisolated(unsafe) private static var handlers: [String: Handler] = [:]

    static func makeSessionConfiguration(
        handler: @escaping Handler
    ) -> (config: URLSessionConfiguration, cleanup: () -> Void) {
        let id = UUID().uuidString
        lock.withLock { handlers[id] = handler }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubURLProtocol.self]
        config.httpAdditionalHeaders = [headerName: id]

        let cleanup: () -> Void = {
            lock.withLock { _ = handlers.removeValue(forKey: id) }
        }
        return (config, cleanup)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let body = readBody(from: request)
        let id = request.value(forHTTPHeaderField: Self.headerName)
        let handler = id.flatMap { key in Self.lock.withLock { Self.handlers[key] } }
        let reply = handler?(request, body) ?? StubResponse(status: 500)
        guard reply.delay > 0 else {
            send(reply)
            return
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + reply.delay) { [self] in
            guard !isStopped.get() else { return }
            send(reply)
        }
    }

    override func stopLoading() {
        isStopped.set(true)
    }

    private let isStopped = LockedBool()

    private func send(_ reply: StubResponse) {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: reply.status,
            httpVersion: "HTTP/1.1",
            headerFields: reply.headers
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: reply.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    private func readBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody {
            return body
        }
        guard let stream = request.httpBodyStream else {
            return nil
        }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            if read > 0 {
                data.append(buffer, count: read)
            } else {
                break
            }
        }
        return data
    }
}

@MainActor
final class FakeWebAuthPresenter: PortalWebAuthPresenter {
    var startedURLs: [URL] = []
    var startedSchemes: [String] = []
    var cancelCount = 0
    var handler: ((URL, String) async throws -> WebAuthOutcome)?

    func start(url: URL, callbackScheme: String) async throws -> WebAuthOutcome {
        startedURLs.append(url)
        startedSchemes.append(callbackScheme)
        if let handler {
            return try await handler(url, callbackScheme)
        }
        return .callback(URL(string: "\(callbackScheme)://paired")!)
    }

    func cancelActiveSession() {
        cancelCount += 1
    }
}

final class LockedBool: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false

    func get() -> Bool { lock.withLock { value } }
    func set(_ newValue: Bool) { lock.withLock { value = newValue } }
}
