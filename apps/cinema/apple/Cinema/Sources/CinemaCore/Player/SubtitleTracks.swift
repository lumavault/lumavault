import Foundation
import LumaVaultSDK

// One subtitle track the viewer can pick in the player.
public struct PlaybackSubtitleTrack: Equatable, Sendable, Identifiable {
    public let id: String
    public let language: String
    public let displayName: String
    public let url: URL

    public init(id: String, language: String, displayName: String, url: URL) {
        self.id = id
        self.language = language
        self.displayName = displayName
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

// Remembers the subtitle language the viewer last chose, so the next title starts with it.
public struct SubtitlePreference: Sendable {
    public static let languageKey = "cinema.subtitleLanguage"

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
        } else {
            defaults.removeObject(forKey: Self.languageKey)
        }
    }

    // The saved language's track, falling back to one that shares its base language, so a
    // saved "en" still picks "en-US". Tracks arrive with regular ones ahead of forced ones.
    public func preferredTrack(in tracks: [PlaybackSubtitleTrack]) -> PlaybackSubtitleTrack? {
        guard let language else { return nil }
        if let exact = tracks.first(where: { $0.language == language }) {
            return exact
        }
        let base = Self.baseLanguage(language)
        return tracks.first { Self.baseLanguage($0.language) == base }
    }

    private static func baseLanguage(_ tag: String) -> String {
        tag.split(separator: "-").first.map { $0.lowercased() } ?? ""
    }
}
