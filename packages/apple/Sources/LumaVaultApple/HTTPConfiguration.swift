import Foundation

public enum AppleHTTP {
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
