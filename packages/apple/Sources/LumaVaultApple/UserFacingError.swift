import Connect
import Foundation

public enum UserFacingError {
    private static let maxFriendlyMessageLength = 180

    private static let rawTransportMarkers: [String] = [
        "<!doctype",
        "<html",
        "<head",
        "<body",
        "<script",
        "<style",
        "</",
        "cloudflare",
        "cf-ray",
        "argo tunnel",
        "error code: 1033",
        "error code: 10",
        "bad gateway",
        "gateway time-out",
        "gateway timeout",
        "service unavailable",
        "origin is unreachable",
        "invalid content-type",
        "unexpected content-type",
        "unsupported content-type",
        "failed to decode",
        "cannot decode",
        "unknown status",
    ]

    // Turns transport, proxy, or Cloudflare HTML errors into short, actionable messages.
    public static func message(for error: Error, fallback: String) -> String {
        if let addressError = error as? ServerAddressError, let description = addressError.errorDescription {
            return description
        }
        if let connectError = error as? ConnectError {
            return message(for: connectError, fallback: fallback)
        }
        if let urlError = error as? URLError {
            return message(for: urlError, fallback: fallback)
        }
        return fallback
    }

    public static func message(for error: ConnectError, fallback: String) -> String {
        if let urlError = error.exception as? URLError {
            return message(for: urlError, fallback: fallback)
        }

        if let raw = error.message?.trimmingCharacters(in: .whitespacesAndNewlines),
           isFriendlyMessage(raw) {
            return raw
        }

        switch error.code {
        case .unavailable, .deadlineExceeded, .unknown:
            return "Could not reach the server. Make sure it is running and check the server address."
        case .unimplemented, .notFound:
            return "Could not find LumaVault at that address. Check the link and make sure the server is up to date."
        case .unauthenticated:
            return "Your session has expired. Please sign in again."
        case .permissionDenied:
            return "You do not have permission to access this on the server."
        default:
            return fallback
        }
    }

    private static func message(for error: URLError, fallback: String) -> String {
        switch error.code {
        case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed:
            return "You appear to be offline. Check your internet connection and try again."
        case .cannotFindHost, .dnsLookupFailed:
            return "Could not find that server. Check the address and make sure the server is running."
        case .cannotConnectToHost, .timedOut:
            return "Could not reach the server. Make sure it is running and reachable from this device."
        case .secureConnectionFailed,
             .serverCertificateUntrusted,
             .serverCertificateHasBadDate,
             .serverCertificateHasUnknownRoot,
             .serverCertificateNotYetValid:
            return "Could not verify the server certificate. Check the server address and HTTPS setup."
        case .appTransportSecurityRequiresSecureConnection:
            return "This address requires HTTPS. Check the link and try https:// instead."
        default:
            return fallback
        }
    }

    private static func isFriendlyMessage(_ message: String) -> Bool {
        guard !message.isEmpty,
              message.count <= maxFriendlyMessageLength,
              !message.contains("\n"),
              !message.contains("\r") else {
            return false
        }

        let lower = message.lowercased()
        if lower.hasPrefix("http 4") || lower.hasPrefix("http 5") || lower.hasPrefix("http/") {
            return false
        }
        for marker in rawTransportMarkers where lower.contains(marker) {
            return false
        }
        return true
    }
}
