import Foundation
import LumaVaultSDK

// Language tags in track metadata arrive as BCP-47 (en-US), ISO 639-2 (eng), or empty.
public enum CinemaLanguage {
    // Subtitles turn on for audio in any other known language, and audio falls back to it.
    public static let fallback = "en"

    private static let unknownCodes: Set<String> = ["und", "unk", "zxx", "mul", "mis"]
    // ISO 639-2/B codes, which Locale only knows by their /T spelling.
    private static let bibliographicCodes = [
        "alb": "sqi", "arm": "hye", "baq": "eus", "bur": "mya", "chi": "zho", "cze": "ces",
        "dut": "nld", "fre": "fra", "geo": "kat", "ger": "deu", "gre": "ell", "ice": "isl",
        "mac": "mkd", "mao": "mri", "may": "msa", "per": "fas", "rum": "ron", "slo": "slk",
        "tib": "bod", "wel": "cym",
    ]

    // The lowercase two-letter primary language (pt-BR and por both give pt), or empty when
    // the tag is missing or undetermined.
    public static func base(_ tag: String) -> String {
        let primary = tag.trimmingCharacters(in: .whitespaces)
            .split(whereSeparator: { $0 == "-" || $0 == "_" })
            .first
            .map { $0.lowercased() } ?? ""
        guard !primary.isEmpty, !unknownCodes.contains(primary) else { return "" }
        if primary.count == 3,
           let alpha2 = Locale.LanguageCode(bibliographicCodes[primary] ?? primary).identifier(.alpha2) {
            return alpha2
        }
        return primary
    }

    // Audio in a known language other than the one subtitles default to.
    public static func isForeign(_ tag: String) -> Bool {
        let language = base(tag)
        return !language.isEmpty && language != fallback
    }
}

// One audio option the player can switch to, described for picking a default.
public struct AudioChoice: Equatable, Sendable {
    public let language: String
    public let isDefault: Bool

    public init(language: String, isDefault: Bool) {
        self.language = language
        self.isDefault = isDefault
    }
}

public enum AudioSelection {
    // The language to try first. A reload keeps the one that is playing (empty when nothing is), so
    // a main audio changed since never switches it mid-title.
    public static func titleChoice(saved: String?, playing: String) -> String? {
        CinemaLanguage.base(playing).isEmpty ? saved : playing
    }

    // The viewer's pick for this title, then its main audio, then the original language, then
    // English, then the option the file marks as default, then the first option.
    public static func preferredIndex(
        in choices: [AudioChoice],
        titleChoice: String?,
        mainAudioLanguage: String,
        originalLanguage: String
    ) -> Int? {
        guard !choices.isEmpty else { return nil }
        for wanted in [titleChoice ?? "", mainAudioLanguage, originalLanguage, CinemaLanguage.fallback] {
            let language = CinemaLanguage.base(wanted)
            guard !language.isEmpty else { continue }
            if let match = choices.firstIndex(where: { CinemaLanguage.base($0.language) == language }) {
                return match
            }
        }
        return choices.firstIndex(where: \.isDefault) ?? 0
    }

    // Describes the player's audio options, borrowing language and default flags from the
    // server's recorded tracks when the file's own options are untagged and line up one to one.
    public static func choices(
        playerLanguages: [String],
        recorded: [Lumavault_Cinema_V1_AudioTrack]
    ) -> [AudioChoice] {
        playerLanguages.enumerated().map { index, language in
            let meta = recorded.count == playerLanguages.count ? recorded[index] : nil
            return AudioChoice(
                language: CinemaLanguage.base(language).isEmpty ? (meta?.language ?? language) : language,
                isDefault: meta?.isDefault ?? (index == 0)
            )
        }
    }

    // The language the player is expected to start in, worked out from the server's recorded
    // tracks before the file's own options load.
    public static func expectedLanguage(
        recorded: [Lumavault_Cinema_V1_AudioTrack],
        titleChoice: String?,
        mainAudioLanguage: String,
        originalLanguage: String
    ) -> String {
        let choices = recorded.map { AudioChoice(language: $0.language, isDefault: $0.isDefault) }
        if let index = preferredIndex(
            in: choices,
            titleChoice: titleChoice,
            mainAudioLanguage: mainAudioLanguage,
            originalLanguage: originalLanguage
        ), !choices[index].language.isEmpty {
            return choices[index].language
        }
        return originalLanguage
    }
}

// Remembers the audio language the viewer switched to for each movie or series.
public struct TitleAudioPreference: Sendable {
    public static let storageKey = "cinema.titleAudioLanguages"
    // Oldest choices are dropped past this many titles so the stored map stays small.
    public static let maxTitles = 200

    private nonisolated(unsafe) let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public func language(forTitle titleKey: String) -> String? {
        guard !titleKey.isEmpty else { return nil }
        return entries().last(where: { $0.first == titleKey })?.last
    }

    public func save(language: String, forTitle titleKey: String) {
        let base = CinemaLanguage.base(language)
        guard !titleKey.isEmpty, !base.isEmpty else { return }
        var stored = entries().filter { $0.first != titleKey }
        stored.append([titleKey, base])
        defaults.set(Array(stored.suffix(Self.maxTitles)), forKey: Self.storageKey)
    }

    // Kept as ordered pairs so the oldest choice is the first one dropped.
    private func entries() -> [[String]] {
        (defaults.array(forKey: Self.storageKey) as? [[String]] ?? []).filter { $0.count == 2 }
    }
}
