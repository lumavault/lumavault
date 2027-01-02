import Foundation

public enum ServerHealthStatus: Equatable, Sendable {
    // oldestAppVersion is the oldest app version the server supports, when it says one.
    case healthy(oldestAppVersion: String?)
    case unhealthy(String)
}

public enum AppleHTTP {
    private struct HealthPayload: Decodable {
        let status: String
        let oldestAppVersion: String?
    }

    // Disables HTTP cookie storage so Better Auth never receives a Cookie header without a trusted Origin.
    public static func makeCookieFreeConfiguration(
        base: URLSessionConfiguration = .ephemeral
    ) -> URLSessionConfiguration {
        let config = (base.copy() as? URLSessionConfiguration) ?? URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        return config
    }

    // Checks GET /healthz and verifies both HTTP 200 and JSON status ok so proxy or captive-portal
    // HTML pages are never mistaken for a live LumaVault API server.
    public static func checkHealth(
        apiURL: URL,
        sessionConfiguration: URLSessionConfiguration? = nil,
        timeout: TimeInterval = 4.0
    ) async -> ServerHealthStatus {
        let config = makeCookieFreeConfiguration(base: sessionConfiguration ?? .ephemeral)
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }

        var request = URLRequest(url: ServerAddress.healthURL(for: apiURL))
        request.httpMethod = "GET"
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        let fallback = "Could not reach the server. Make sure it is running and check the server address."
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                return .unhealthy(fallback)
            }
            guard let payload = try? JSONDecoder().decode(HealthPayload.self, from: data),
                  payload.status.lowercased() == "ok" else {
                return .unhealthy(fallback)
            }
            return .healthy(oldestAppVersion: payload.oldestAppVersion)
        } catch {
            return .unhealthy(UserFacingError.message(for: error, fallback: fallback))
        }
    }

    // Best-effort revocation of a Bearer session on Better Auth without cookies or an Origin header.
    public static func revokeBearerSession(
        apiURL: URL,
        token: String,
        sessionConfiguration: URLSessionConfiguration? = nil
    ) async {
        let config = makeCookieFreeConfiguration(base: sessionConfiguration ?? .ephemeral)
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }

        var request = URLRequest(url: ServerAddress.signOutURL(for: apiURL))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = Data("{}".utf8)

        _ = try? await session.data(for: request)
    }
}
