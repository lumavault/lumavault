import Foundation

// One subtitle track the stream offers, as the player lists it from the playlist.
public struct SubtitleOption: Equatable, Sendable {
    public let name: String
    public let language: String
    // A forced track holds only the lines spoken in another language. The system shows it on
    // its own, and its menu does not list it.
    public let isForced: Bool

    public init(name: String, language: String, isForced: Bool) {
        self.name = name
        self.language = language
        self.isForced = isForced
    }
}

// Who decides the subtitles: the system, or a pick of a track or of none.
public enum SubtitleSelection: Equatable, Sendable {
    // The system chooses, which shows forced lines and honours the Accessibility caption setting.
    case automatic
    case chosen(SubtitleOption?)
}

// Remembers the subtitle language the viewer last chose, one setting for all titles. Choices
// made while the audio is in another language are kept apart: such titles show English
// subtitles until the viewer turns them off during one.
public struct SubtitlePreference: Sendable {
    public static let languageKey = "cinema.subtitleLanguage"
    public static let foreignAudioLanguageKey = "cinema.subtitleForeignAudioLanguage"
    public static let foreignAudioOffKey = "cinema.subtitleForeignAudioOff"

    private nonisolated(unsafe) let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    // Nil means subtitles are off.
    public var language: String? {
        defaults.string(forKey: Self.languageKey)
    }

    // Only a full track with a language is remembered. A forced track, or one with no language
    // that cannot be matched on the next title, saves off.
    public func save(_ track: SubtitleOption?, foreignAudio: Bool) {
        let language = track.flatMap { $0.isForced ? nil : $0.language } ?? ""
        if foreignAudio {
            defaults.set(language.isEmpty, forKey: Self.foreignAudioOffKey)
            if !language.isEmpty {
                defaults.set(language, forKey: Self.foreignAudioLanguageKey)
            }
        } else if language.isEmpty {
            defaults.removeObject(forKey: Self.languageKey)
        } else {
            defaults.set(language, forKey: Self.languageKey)
        }
    }

    // The saved language's full track, falling back to one that shares its base language, so a
    // saved "en" still picks "en-US". The first match in the playlist's order wins.
    public func preferredTrack(in tracks: [SubtitleOption], foreignAudio: Bool) -> SubtitleOption? {
        let full = tracks.filter { !$0.isForced }
        if foreignAudio {
            guard !defaults.bool(forKey: Self.foreignAudioOffKey) else { return nil }
            let language = defaults.string(forKey: Self.foreignAudioLanguageKey) ?? CinemaLanguage.fallback
            return Self.match(language, in: full)
        }
        guard let language else { return nil }
        return Self.match(language, in: full)
    }

    private static func match(_ language: String, in candidates: [SubtitleOption]) -> SubtitleOption? {
        if let exact = candidates.first(where: { $0.language == language }) {
            return exact
        }
        let base = CinemaLanguage.base(language)
        guard !base.isEmpty else { return nil }
        return candidates.first { CinemaLanguage.base($0.language) == base }
    }
}

// Decides when the app steps in on the system's subtitle choice, and which changes are the
// viewer's to remember. The app picks a track only for its own rules: English for foreign audio,
// and the remembered language on a new title. Otherwise the system keeps choosing.
public struct SubtitleRules: Sendable {
    public private(set) var tracks: [SubtitleOption] = []
    public private(set) var selection: SubtitleSelection = .automatic

    private let preference: SubtitlePreference
    private var foreignAudio = false
    // Once the viewer picks for this title, an audio switch no longer changes subtitles.
    private var viewerPicked = false
    // Handing the choice back to the system lands later than the call, so the stale manual
    // selection seen in between is not the viewer's.
    private var awaitingAutomatic = false

    public init(preference: SubtitlePreference = SubtitlePreference()) {
        self.preference = preference
    }

    // A new stream is ready, starting under the system's choice. Returns what to apply. A
    // refresh or better copy of the same title keeps the playing track, or Off.
    public mutating func start(
        tracks newTracks: [SubtitleOption],
        audioLanguage: String,
        sameTitle: Bool
    ) -> SubtitleSelection {
        let previous = selection
        tracks = newTracks
        foreignAudio = CinemaLanguage.isForeign(audioLanguage)
        awaitingAutomatic = false
        if !sameTitle {
            viewerPicked = false
        }
        if sameTitle, case .chosen(let playing) = previous {
            if let playing {
                selection = matching(playing).map { .chosen($0) } ?? .automatic
            } else {
                selection = .chosen(nil)
            }
        } else if sameTitle {
            selection = .automatic
        } else {
            selection = ruleSelection()
        }
        return selection
    }

    // The audio language changed mid-title. Returns what to apply, or nil to leave it.
    public mutating func audioChanged(to language: String) -> SubtitleSelection? {
        let foreign = CinemaLanguage.isForeign(language)
        guard foreign != foreignAudio else { return nil }
        foreignAudio = foreign
        guard !viewerPicked else { return nil }
        let target = ruleSelection()
        guard target != selection else { return nil }
        awaitingAutomatic = target == .automatic
        selection = target
        return target
    }

    // The player reported its selection. The system's own picks and the app's are left alone;
    // anything else is the viewer's, and is remembered.
    public mutating func playerChanged(to current: SubtitleSelection) {
        if awaitingAutomatic {
            if current == .automatic {
                awaitingAutomatic = false
            }
            return
        }
        remember(current)
    }

    // What the player reports after a change: the option playing, and whether it says the system
    // is choosing. It also says so while a picked track, or Off, is what the system would choose
    // itself. Where only the app picks, a report that matches the pick is therefore the pick.
    // Where the system's own menu picks too, the report is taken as given.
    public mutating func playerReported(playing: SubtitleSelection, systemChoosing: Bool, onlyAppPicks: Bool) {
        let isOwnPick = onlyAppPicks && playing == selection
        playerChanged(to: systemChoosing && !isOwnPick ? .automatic : playing)
    }

    // The viewer picked a row in the app's own menu, which is remembered as a pick in the
    // system's menu is. The player reports the same selection afterwards, which changes nothing.
    public mutating func viewerChose(_ choice: SubtitleSelection) {
        awaitingAutomatic = choice == .automatic
        remember(choice)
    }

    private mutating func remember(_ current: SubtitleSelection) {
        guard current != selection else { return }
        selection = current
        guard case .chosen(let track) = current else { return }
        viewerPicked = true
        preference.save(track, foreignAudio: foreignAudio)
    }

    // The player closed, so the next stream is a new title.
    public mutating func reset() {
        tracks = []
        selection = .automatic
        foreignAudio = false
        viewerPicked = false
        awaitingAutomatic = false
    }

    private func ruleSelection() -> SubtitleSelection {
        preference.preferredTrack(in: tracks, foreignAudio: foreignAudio).map { .chosen($0) } ?? .automatic
    }

    // The same track in the new stream: by name first, then by language and kind.
    private func matching(_ track: SubtitleOption) -> SubtitleOption? {
        tracks.first { $0.name == track.name }
            ?? tracks.first { $0.language == track.language && $0.isForced == track.isForced }
    }
}

// One row of the Subtitles menu.
public enum SubtitleMenuRow: Equatable, Sendable {
    case off
    case automatic
    case track(SubtitleOption)

    // What picking the row selects.
    public var selection: SubtitleSelection {
        switch self {
        case .off: .chosen(nil)
        case .automatic: .automatic
        case .track(let track): .chosen(track)
        }
    }
}

// The rows of the Subtitles menu and the one that is checked: Off, Auto, then one row per
// language, standing for the first full track in that language. Forced tracks get no row. A
// stream with no full track has no rows, so there is no menu.
public struct SubtitleMenuRows: Equatable, Sendable {
    public let rows: [SubtitleMenuRow]
    // Nil while a track with no row plays, such as a forced one.
    public let checked: SubtitleMenuRow?

    public init(tracks: [SubtitleOption] = [], selection: SubtitleSelection = .automatic) {
        var listed: [SubtitleOption] = []
        for track in tracks where !track.isForced {
            if !listed.contains(where: { Self.sharesRow($0, track) }) {
                listed.append(track)
            }
        }
        guard !listed.isEmpty else {
            rows = []
            checked = nil
            return
        }
        rows = [.off, .automatic] + listed.map { .track($0) }
        switch selection {
        case .automatic:
            checked = .automatic
        case .chosen(nil):
            checked = .off
        case .chosen(let track?):
            checked = track.isForced ? nil : listed.first { Self.sharesRow($0, track) }.map { .track($0) }
        }
    }

    // Tracks in one language share a row. A track with no known language has its own.
    private static func sharesRow(_ first: SubtitleOption, _ second: SubtitleOption) -> Bool {
        let language = CinemaLanguage.base(first.language)
        return language.isEmpty ? first == second : language == CinemaLanguage.base(second.language)
    }
}
