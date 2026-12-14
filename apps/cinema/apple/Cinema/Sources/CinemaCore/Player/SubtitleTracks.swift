import Foundation
import LumaVaultSDK

// One subtitle track the viewer can pick in the player.
public struct PlaybackSubtitleTrack: Equatable, Sendable, Identifiable {
    public let id: String
    public let language: String
    public let displayName: String
    // A forced track holds only the lines spoken in another language.
    public let isForced: Bool
    public let url: URL

    public init(id: String, language: String, displayName: String, isForced: Bool, url: URL) {
        self.id = id
        self.language = language
        self.displayName = displayName
        self.isForced = isForced
        self.url = url
    }

    // Tracks without a usable link are left out, since there is nothing to load for them.
    public static func tracks(
        from wire: [Lumavault_Cinema_V1_SubtitleTrack],
        locale: Locale = .current
    ) -> [PlaybackSubtitleTrack] {
        wire.compactMap { track in
            guard let url = URL(string: track.url), !track.url.isEmpty else { return nil }
            return PlaybackSubtitleTrack(
                id: track.id,
                language: track.language,
                displayName: displayName(for: track, locale: locale),
                isForced: track.isForced,
                url: url
            )
        }
    }

    private static func displayName(
        for track: Lumavault_Cinema_V1_SubtitleTrack,
        locale: Locale
    ) -> String {
        var name = track.label
        if name.isEmpty {
            name = locale.localizedString(forIdentifier: track.language) ?? track.language
        }
        if name.isEmpty {
            name = "Unknown"
        }
        if track.isForced && !name.localizedCaseInsensitiveContains("forced") {
            name += " (Forced)"
        }
        return name
    }
}

// Remembers the subtitle language the viewer last chose, and whether it was a forced track, so
// the next title starts with the same kind.
public struct SubtitlePreference: Sendable {
    public static let languageKey = "cinema.subtitleLanguage"
    public static let forcedKey = "cinema.subtitleForced"

    private nonisolated(unsafe) let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    // Nil means subtitles are off.
    public var language: String? {
        defaults.string(forKey: Self.languageKey)
    }

    // A track with no language cannot be matched on the next title, so choosing it saves off.
    public func save(_ track: PlaybackSubtitleTrack?) {
        if let language = track?.language, !language.isEmpty {
            defaults.set(language, forKey: Self.languageKey)
            defaults.set(track?.isForced ?? false, forKey: Self.forcedKey)
        } else {
            defaults.removeObject(forKey: Self.languageKey)
            defaults.removeObject(forKey: Self.forcedKey)
        }
    }

    // The saved language's track, falling back to one that shares its base language, so a
    // saved "en" still picks "en-US". The first match in the server's order wins. Only tracks
    // of the saved kind count: a viewer who chose a forced track gets nothing rather than
    // every line subtitled, and the other way round.
    public func preferredTrack(in tracks: [PlaybackSubtitleTrack]) -> PlaybackSubtitleTrack? {
        guard let language else { return nil }
        let forced = defaults.bool(forKey: Self.forcedKey)
        let candidates = tracks.filter { $0.isForced == forced }
        if let exact = candidates.first(where: { $0.language == language }) {
            return exact
        }
        let base = Self.baseLanguage(language)
        return candidates.first { Self.baseLanguage($0.language) == base }
    }

    private static func baseLanguage(_ tag: String) -> String {
        tag.split(separator: "-").first.map { $0.lowercased() } ?? ""
    }
}
