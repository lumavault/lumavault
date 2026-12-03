import Foundation

public enum ServerAddressError: Error, LocalizedError, Equatable, Sendable {
    case empty
    case invalidAddress
    case unsupportedScheme
    case invalidPortalURL

    public var errorDescription: String? {
        switch self {
        case .empty:
            return "Enter your LumaVault server address."
        case .invalidAddress:
            return "That does not look like a valid server address."
        case .unsupportedScheme:
            return "Only http and https server addresses are supported."
        case .invalidPortalURL:
            return "The server returned an invalid Portal address."
        }
    }
}

public enum ServerAddress {
    private static let rpcSuffix = "/api/rpc"

    // Turns user-entered server text into the canonical API base URL without /api/rpc or trailing slashes.
    public static func normalizeAPIURL(_ raw: String) throws -> URL {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw ServerAddressError.empty
        }

        let candidate: String
        if trimmed.contains("://") {
            candidate = trimmed
        } else {
            candidate = addDefaultSchemeAndSubdomain(trimmed)
        }

        guard var components = URLComponents(string: candidate) else {
            throw ServerAddressError.invalidAddress
        }

        guard let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            throw ServerAddressError.unsupportedScheme
        }
        guard let host = components.host, !host.isEmpty else {
            throw ServerAddressError.invalidAddress
        }
        guard components.user == nil, components.password == nil else {
            throw ServerAddressError.invalidAddress
        }

        components.scheme = scheme
        components.host = host.lowercased()
        components.query = nil
        components.fragment = nil
        components.path = stripRPCSuffixAndTrailingSlashes(components.path)

        guard let url = components.url else {
            throw ServerAddressError.invalidAddress
        }
        return url
    }

    // Validates a Portal URL discovered from GetSetupStatus.
    public static func validatePortalURL(_ raw: String) throws -> URL {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, var components = URLComponents(string: trimmed) else {
            throw ServerAddressError.invalidPortalURL
        }
        guard let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            throw ServerAddressError.invalidPortalURL
        }
        guard let host = components.host, !host.isEmpty else {
            throw ServerAddressError.invalidPortalURL
        }
        guard components.user == nil, components.password == nil else {
            throw ServerAddressError.invalidPortalURL
        }

        components.scheme = scheme
        components.host = host.lowercased()
        components.query = nil
        components.fragment = nil
        components.path = trimTrailingSlashes(components.path)

        guard let url = components.url else {
            throw ServerAddressError.invalidPortalURL
        }
        return url
    }

    // Builds the Connect-RPC base URL under /api/rpc for a normalized API URL.
    public static func rpcBaseURL(for apiURL: URL) -> URL {
        let base = apiURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: "\(base)\(rpcSuffix)") ?? apiURL
    }

    // Builds the Better Auth sign-out endpoint URL for a normalized API URL.
    public static func signOutURL(for apiURL: URL) -> URL {
        let base = apiURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: "\(base)/api/auth/sign-out") ?? apiURL
    }

    // Builds the API health check endpoint URL for a normalized API URL.
    public static func healthURL(for apiURL: URL) -> URL {
        let base = apiURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: "\(base)/healthz") ?? apiURL
    }

    // Builds the Portal pairing URL with pre-filled code and optional allowlisted app return slug.
    public static func portalPairingURL(portalURL: URL, code: String, appSlug: String? = nil) -> URL? {
        let base = portalURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard var components = URLComponents(string: "\(base)/pair") else {
            return nil
        }
        var items = [URLQueryItem(name: "code", value: code)]
        if let appSlug, !appSlug.isEmpty {
            items.append(URLQueryItem(name: "app", value: appSlug))
        }
        components.queryItems = items
        return components.url
    }

    private static func addDefaultSchemeAndSubdomain(_ raw: String) -> String {
        let authorityEnd = raw.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? raw.endIndex
        let authority = String(raw[..<authorityEnd])
        let rest = String(raw[authorityEnd...])

        let lowerAuthority = authority.lowercased()
        let hostOnly = extractHost(fromAuthority: lowerAuthority)
        let hasExplicitPort = authorityHasPort(lowerAuthority)

        if isLocalOrIPHost(hostOnly) || hasExplicitPort {
            return "http://\(authority)\(rest)"
        }
        if hostOnly.hasPrefix("api.") {
            return "https://\(authority)\(rest)"
        }
        return "https://api.\(authority)\(rest)"
    }

    private static func extractHost(fromAuthority authority: String) -> String {
        if authority.hasPrefix("[") {
            if let closeBracket = authority.firstIndex(of: "]") {
                return String(authority[...closeBracket])
            }
            return authority
        }
        if let colon = authority.firstIndex(of: ":") {
            return String(authority[..<colon])
        }
        return authority
    }

    private static func authorityHasPort(_ authority: String) -> Bool {
        if authority.hasPrefix("[") {
            guard let closeBracket = authority.firstIndex(of: "]") else { return false }
            let afterBracket = authority.index(after: closeBracket)
            return afterBracket < authority.endIndex && authority[afterBracket] == ":"
        }
        return authority.contains(":")
    }

    private static func isLocalOrIPHost(_ host: String) -> Bool {
        if host == "localhost" || host.hasSuffix(".local") {
            return true
        }
        if host.hasPrefix("[") && host.hasSuffix("]") {
            return true
        }
        let octets = host.split(separator: ".", omittingEmptySubsequences: false)
        if octets.count == 4, octets.allSatisfy({ part in
            guard let value = Int(part), value >= 0, value <= 255 else { return false }
            return !part.isEmpty && part.allSatisfy(\.isASCII) && part.allSatisfy(\.isNumber)
        }) {
            return true
        }
        return false
    }

    private static func stripRPCSuffixAndTrailingSlashes(_ path: String) -> String {
        var cleaned = trimTrailingSlashes(path)
        if cleaned.lowercased().hasSuffix(rpcSuffix) {
            cleaned = String(cleaned.dropLast(rpcSuffix.count))
            cleaned = trimTrailingSlashes(cleaned)
        }
        return cleaned
    }

    private static func trimTrailingSlashes(_ path: String) -> String {
        var cleaned = path
        while cleaned.hasSuffix("/") {
            cleaned.removeLast()
        }
        return cleaned
    }
}
