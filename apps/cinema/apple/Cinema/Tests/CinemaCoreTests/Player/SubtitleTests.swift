import CinemaCore
import Foundation
import Testing

@Suite
struct SubtitleTests {
    private static let english = SubtitleOption(name: "English", language: "en", isForced: false)
    private static let englishUS = SubtitleOption(name: "English (US)", language: "en-US", isForced: false)
    private static let englishForced = SubtitleOption(name: "English (Forced)", language: "en", isForced: true)
    private static let spanish = SubtitleOption(name: "Spanish", language: "es", isForced: false)
    private static let untagged = SubtitleOption(name: "Unknown", language: "", isForced: false)
    private static let tracks = [englishForced, english, spanish]

    @Test func remembersTheChosenLanguageAcrossTitles() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }
        let tracks = [Self.spanish, Self.englishUS, Self.untagged]

        #expect(preference.preferredTrack(in: tracks, foreignAudio: false) == nil)

        preference.save(Self.spanish, foreignAudio: false)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: false) == Self.spanish)

        // A saved base language still finds a regional track.
        defaults.set("en", forKey: SubtitlePreference.languageKey)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: false) == Self.englishUS)

        // A track with no language, a forced track, or none all save off.
        for off in [Self.untagged, Self.englishForced, nil] {
            preference.save(Self.spanish, foreignAudio: false)
            preference.save(off, foreignAudio: false)
            #expect(preference.preferredTrack(in: tracks, foreignAudio: false) == nil)
        }
    }

    @Test func neverPicksAForcedTrack() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }

        preference.save(Self.english, foreignAudio: false)
        #expect(preference.preferredTrack(in: [Self.englishForced], foreignAudio: false) == nil)
        #expect(preference.preferredTrack(in: [Self.englishForced], foreignAudio: true) == nil)
    }

    @Test func foreignAudioShowsEnglishUntilTurnedOffDuringOne() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }
        let tracks = [Self.englishForced, Self.englishUS, Self.spanish]

        #expect(preference.preferredTrack(in: tracks, foreignAudio: false) == nil)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: true) == Self.englishUS)

        // A pick during foreign audio carries to the next foreign title only.
        preference.save(Self.spanish, foreignAudio: true)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: true) == Self.spanish)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: false) == nil)

        // Turning them off during foreign audio keeps them off for foreign titles.
        preference.save(nil, foreignAudio: true)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: true) == nil)
        preference.save(Self.englishUS, foreignAudio: true)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: true) == Self.englishUS)
    }

    @Test func startsOnTheAppsOwnRulesOrLeavesTheSystemChoosing() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }
        var rules = SubtitleRules(preference: preference)

        // Japanese audio starts on full English subtitles.
        #expect(rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: false) == .chosen(Self.english))

        // English audio with nothing remembered leaves the system choosing, so forced lines show.
        #expect(rules.start(tracks: Self.tracks, audioLanguage: "en", sameTitle: false) == .automatic)

        // A remembered language starts the next title on it.
        preference.save(Self.spanish, foreignAudio: false)
        #expect(rules.start(tracks: Self.tracks, audioLanguage: "en", sameTitle: false) == .chosen(Self.spanish))

        // A title without that language leaves the system choosing.
        #expect(rules.start(tracks: [Self.english], audioLanguage: "en", sameTitle: false) == .automatic)
    }

    @Test func audioSwitchAppliesTheRulesAgainUntilTheViewerPicks() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }
        var rules = SubtitleRules(preference: preference)
        _ = rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: false)

        // Switching to English audio hands the choice back to the system.
        #expect(rules.audioChanged(to: "en-US") == .automatic)
        // The system's own pick that follows is not saved.
        rules.playerChanged(to: .chosen(Self.english))
        rules.playerChanged(to: .automatic)
        #expect(preference.language == nil)

        // Back to Japanese turns English on again; another foreign language changes nothing.
        #expect(rules.audioChanged(to: "ja") == .chosen(Self.english))
        #expect(rules.audioChanged(to: "ko") == nil)

        // After the viewer picks for this title, audio switches leave subtitles alone.
        rules.playerChanged(to: .chosen(Self.spanish))
        #expect(rules.audioChanged(to: "en") == nil)
    }

    @Test func savesOnlyTheViewersChanges() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }
        var rules = SubtitleRules(preference: preference)
        _ = rules.start(tracks: Self.tracks, audioLanguage: "en", sameTitle: false)

        // The system choosing on its own, or reporting the app's own pick, saves nothing.
        rules.playerChanged(to: .automatic)
        #expect(preference.language == nil)

        // A full track picked by the viewer is remembered.
        rules.playerChanged(to: .chosen(Self.spanish))
        #expect(preference.language == "es")

        // The same selection reported again saves nothing new.
        defaults.set("fr", forKey: SubtitlePreference.languageKey)
        rules.playerChanged(to: .chosen(Self.spanish))
        #expect(preference.language == "fr")

        // A forced track or none saves off.
        rules.playerChanged(to: .chosen(Self.englishForced))
        #expect(preference.language == nil)
        rules.playerChanged(to: .chosen(Self.spanish))
        rules.playerChanged(to: .chosen(nil))
        #expect(preference.language == nil)

        // The viewer handing back to Auto is not a choice to remember.
        rules.playerChanged(to: .chosen(Self.spanish))
        rules.playerChanged(to: .automatic)
        #expect(preference.language == "es")

        // Off during foreign audio is saved for foreign titles only.
        _ = rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: false)
        rules.playerChanged(to: .chosen(nil))
        #expect(preference.language == "es")
        #expect(preference.preferredTrack(in: Self.tracks, foreignAudio: true) == nil)
    }

    @Test func sameTitleRefreshKeepsThePlayingTrackOrOff() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }
        var rules = SubtitleRules(preference: preference)
        let betterCopy = [
            SubtitleOption(name: "Spanish", language: "es-419", isForced: false),
            SubtitleOption(name: "English", language: "en", isForced: false),
        ]

        // The app's pick for foreign audio carries to the better copy, matched by name.
        _ = rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: false)
        #expect(rules.start(tracks: betterCopy, audioLanguage: "ja", sameTitle: true) == .chosen(betterCopy[1]))

        // A viewer's Off stays off, even for foreign audio.
        rules.playerChanged(to: .chosen(nil))
        #expect(rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: true) == .chosen(nil))

        // Without a name match, the same language and kind is kept.
        rules.playerChanged(to: .chosen(Self.englishForced))
        let renamed = [SubtitleOption(name: "English Forced", language: "en", isForced: true)]
        #expect(rules.start(tracks: renamed, audioLanguage: "ja", sameTitle: true) == .chosen(renamed[0]))

        // A track the new copy lacks hands the choice back to the system.
        #expect(rules.start(tracks: [Self.spanish], audioLanguage: "ja", sameTitle: true) == .automatic)

        // The system choosing stays with the system.
        #expect(rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: true) == .automatic)

        // The viewer's pick still holds through the refresh when the audio switches.
        #expect(rules.audioChanged(to: "en") == nil)

        // A new title starts over from the rules.
        #expect(rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: false) == .automatic)
        rules.reset()
        defaults.removeObject(forKey: SubtitlePreference.foreignAudioOffKey)
        #expect(rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: false) == .chosen(Self.english))
    }

    @Test func menuListsOffAutoAndOneRowPerLanguage() {
        let menu = SubtitleMenuRows(
            tracks: [Self.englishForced, Self.english, Self.spanish, Self.englishUS, Self.untagged],
            selection: .automatic
        )

        // Forced tracks get no row, and a second track in a language shares the first one's.
        #expect(menu.rows == [.off, .automatic, .track(Self.english), .track(Self.spanish), .track(Self.untagged)])
        #expect(menu.checked == .automatic)
        #expect(menu.rows.map(\.selection) == [
            .chosen(nil), .automatic, .chosen(Self.english), .chosen(Self.spanish), .chosen(Self.untagged),
        ])

        // Tracks with no language each keep their own row.
        let other = SubtitleOption(name: "Signs", language: "", isForced: false)
        #expect(SubtitleMenuRows(tracks: [Self.untagged, other]).rows == [
            .off, .automatic, .track(Self.untagged), .track(other),
        ])
    }

    @Test func menuChecksTheRowThatIsPlaying() {
        let tracks = [Self.englishForced, Self.english, Self.spanish, Self.englishUS]

        #expect(SubtitleMenuRows(tracks: tracks, selection: .chosen(nil)).checked == .off)
        #expect(SubtitleMenuRows(tracks: tracks, selection: .chosen(Self.spanish)).checked == .track(Self.spanish))
        // A track that shares a language's row checks that row.
        #expect(SubtitleMenuRows(tracks: tracks, selection: .chosen(Self.englishUS)).checked == .track(Self.english))
        // A forced track has no row to check.
        #expect(SubtitleMenuRows(tracks: tracks, selection: .chosen(Self.englishForced)).checked == nil)
    }

    @Test func menuIsEmptyWithNothingToChoose() {
        #expect(SubtitleMenuRows().rows.isEmpty)
        #expect(SubtitleMenuRows(tracks: [Self.englishForced], selection: .automatic).rows.isEmpty)
    }

    @Test func aPickInTheAppsMenuIsRememberedLikeOneInTheSystems() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }
        var rules = SubtitleRules(preference: preference)
        _ = rules.start(tracks: Self.tracks, audioLanguage: "ja", sameTitle: false)

        rules.viewerChose(.chosen(Self.spanish))
        #expect(rules.selection == .chosen(Self.spanish))
        #expect(preference.preferredTrack(in: Self.tracks, foreignAudio: true) == Self.spanish)
        // The player reporting the same pick changes nothing, and audio switches leave it alone.
        rules.playerChanged(to: .chosen(Self.spanish))
        #expect(rules.audioChanged(to: "en") == nil)

        // Auto is not a choice to remember. The stale selection the player reports before the
        // system takes over is not saved either.
        rules.viewerChose(.automatic)
        rules.playerChanged(to: .chosen(Self.english))
        rules.playerChanged(to: .automatic)
        #expect(rules.selection == .automatic)
        #expect(preference.language == nil)

        // Off is remembered, and carries to a refresh of the same title.
        rules.viewerChose(.chosen(nil))
        #expect(rules.start(tracks: Self.tracks, audioLanguage: "en", sameTitle: true) == .chosen(nil))
    }

    @Test func aReportThatMatchesThePickIsThePickWhereOnlyTheAppPicks() throws {
        let (preference, defaults, suite) = try makePreference()
        defer { defaults.removePersistentDomain(forName: suite) }
        var rules = SubtitleRules(preference: preference)
        _ = rules.start(tracks: Self.tracks, audioLanguage: "en", sameTitle: false)

        // The player says the system is choosing while the picked track is the system's own choice.
        rules.viewerChose(.chosen(Self.english))
        rules.playerReported(playing: .chosen(Self.english), systemChoosing: true, onlyAppPicks: true)
        #expect(rules.selection == .chosen(Self.english))
        // Off is kept the same way.
        rules.viewerChose(.chosen(nil))
        rules.playerReported(playing: .chosen(nil), systemChoosing: true, onlyAppPicks: true)
        #expect(rules.selection == .chosen(nil))

        // Another track under the system's choice is the system choosing.
        rules.playerReported(playing: .chosen(Self.spanish), systemChoosing: true, onlyAppPicks: true)
        #expect(rules.selection == .automatic)

        // A report without the system choosing is the track playing.
        rules.playerReported(playing: .chosen(Self.spanish), systemChoosing: false, onlyAppPicks: true)
        #expect(rules.selection == .chosen(Self.spanish))

        // Where the system's own menu picks too, the report is taken as given.
        rules.playerReported(playing: .chosen(Self.spanish), systemChoosing: true, onlyAppPicks: false)
        #expect(rules.selection == .automatic)
    }

    private func makePreference() throws -> (SubtitlePreference, UserDefaults, String) {
        let suite = "subtitle-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        return (SubtitlePreference(defaults: defaults), defaults, suite)
    }
}
