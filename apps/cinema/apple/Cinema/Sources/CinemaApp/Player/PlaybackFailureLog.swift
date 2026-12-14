import AVFoundation
import Foundation
import OSLog

// Writes the real AVPlayer error to the unified log when playback fails, since the player
// screen only shows a generic message. Read it in Xcode or Console under category Player.
enum PlaybackFailureLog {
    private static let logger = Logger(subsystem: "com.lumavault.cinema", category: "Player")

    // Notes where each stream loads from, so a later failure can be matched to its server.
    static func recordLoad(url: URL, mimeType: String) {
        logger.info("Loading stream \(describe(url), privacy: .public) as \(mimeType, privacy: .public)")
    }

    static func record(item: AVPlayerItem, error: Error?) {
        logger.error("Playback failed: \(describe(error ?? item.error), privacy: .public)")
        for event in item.errorLog()?.events ?? [] {
            logger.error(
                """
                Player error log: \(event.errorDomain, privacy: .public) \(event.errorStatusCode) \
                \(event.errorComment ?? "", privacy: .public) server \(event.serverAddress ?? "", privacy: .public)
                """
            )
        }
    }

    // Leaves out the query string because it carries the signed ticket.
    private static func describe(_ url: URL) -> String {
        let port = url.port.map { ":\($0)" } ?? ""
        return "\(url.scheme ?? "")://\(url.host ?? "")\(port)\(url.path)"
    }

    private static func describe(_ error: Error?) -> String {
        guard let error = error as NSError? else { return "no error reported" }
        var parts: [String] = []
        var current: NSError? = error
        while let nsError = current {
            parts.append("\(nsError.domain) \(nsError.code) \(nsError.localizedDescription)")
            current = nsError.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return parts.joined(separator: " <- ")
    }
}
