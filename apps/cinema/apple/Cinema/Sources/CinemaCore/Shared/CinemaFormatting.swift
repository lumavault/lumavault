import Foundation
import LumaVaultSDK

public enum CinemaFormatting {
    public static func runtime(minutes: UInt32) -> String {
        guard minutes > 0 else { return "" }
        let hours = minutes / 60
        let remainder = minutes % 60
        if hours == 0 {
            return "\(remainder)m"
        }
        if remainder == 0 {
            return "\(hours)h"
        }
        return "\(hours)h \(remainder)m"
    }

    public static func episodeCode(season: UInt32, episode: UInt32) -> String {
        "S\(season) E\(episode)"
    }

    public static func episodeCount(_ count: UInt32) -> String {
        guard count > 0 else { return "" }
        return count == 1 ? "1 episode" : "\(count) episodes"
    }

    public static func progressFraction(positionMs: UInt64, durationMs: UInt64) -> Double {
        guard durationMs > 0 else { return 0 }
        let raw = Double(positionMs) / Double(durationMs)
        return min(max(raw, 0), 1)
    }

    public static func progressFraction(for progress: Lumavault_Cinema_V1_WatchProgress?) -> Double {
        guard let progress else { return 0 }
        if progress.finished {
            return 1
        }
        return progressFraction(positionMs: progress.positionMs, durationMs: progress.durationMs)
    }

    // Resume shows only when playback started and has not reached finished status.
    public static func canResume(_ progress: Lumavault_Cinema_V1_WatchProgress?) -> Bool {
        guard let progress else { return false }
        return !progress.finished && progress.positionMs > 0
    }

    public static func timestamp(milliseconds: UInt64) -> String {
        let totalSeconds = milliseconds / 1000
        let hours = totalSeconds / 3600
        let minutes = (totalSeconds % 3600) / 60
        let seconds = totalSeconds % 60
        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, seconds)
        }
        return String(format: "%d:%02d", minutes, seconds)
    }
}
