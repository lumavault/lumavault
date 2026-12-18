import CinemaCore
import Foundation
import LumaVaultSDK
import Testing

@Suite
struct SubtitleTests {
    @Test func parsesCuesAndDropsWhatItCannotShow() {
        let source = """
        WEBVTT

        NOTE made by a converter

        STYLE
        ::cue { color: red }

        intro
        00:00:01.000 --> 00:00:03.500 line:90% align:center
        <i>Hello</i> &amp; <c.yellow>welcome</c>
        second line

        01:02.000 --> 01:04,250
        No hours here

        00:00:09.000 --> 00:00:08.000
        Ends before it starts

        1:00:00.000 --> 1:00:02.000
        <v Ada>

        00:00:10.000 --> inf
        Never ends

        02:00.000 --> 02:01.000
        Before a spaced line
        \u{20}\t
        02:02.000 --> 02:03.000
        After a spaced line
        """.replacingOccurrences(of: "\n", with: "\r\n")

        #expect(WebVTT.parse(source) == [
            SubtitleCue(start: 1, end: 3.5, text: "Hello & welcome\nsecond line"),
            SubtitleCue(start: 62, end: 64.25, text: "No hours here"),
            SubtitleCue(start: 120, end: 121, text: "Before a spaced line"),
            SubtitleCue(start: 122, end: 123, text: "After a spaced line"),
        ])
    }

    @Test func findsTheTextShowingAtATime() {
        let cues = [
            SubtitleCue(start: 1, end: 3, text: "one"),
            SubtitleCue(start: 2, end: 4, text: "two"),
        ]
        #expect(WebVTT.text(at: 0.5, in: cues) == "")
        #expect(WebVTT.text(at: 1, in: cues) == "one")
        #expect(WebVTT.text(at: 2.5, in: cues) == "one\ntwo")
        #expect(WebVTT.text(at: 4, in: cues) == "")
    }

    @Test func namesTracksAndSkipsOnesWithoutALink() {
        let tracks = PlaybackSubtitleTrack.tracks(
            from: [
                wireTrack(id: "a", language: "en", label: "English (CC)"),
                wireTrack(id: "b", language: "es"),
                wireTrack(id: "c", language: "fr", isForced: true),
                wireTrack(id: "d", language: ""),
                wireTrack(id: "e", language: "de", url: ""),
            ],
            locale: Locale(identifier: "en_US")
        )
        #expect(tracks.map(\.id) == ["a", "b", "c", "d"])
        #expect(tracks.map(\.displayName) == ["English (CC)", "Spanish", "French (Forced)", "Unknown"])
    }

    @Test func remembersTheChosenLanguageAcrossTitles() throws {
        let suite = "subtitle-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preference = SubtitlePreference(defaults: defaults)
        let tracks = PlaybackSubtitleTrack.tracks(from: [
            wireTrack(id: "es", language: "es"),
            wireTrack(id: "en-us", language: "en-US"),
            wireTrack(id: "none", language: ""),
        ])

        #expect(preference.preferredTrack(in: tracks) == nil)

        preference.save(tracks[0])
        #expect(preference.preferredTrack(in: tracks)?.id == "es")

        defaults.set("en", forKey: SubtitlePreference.languageKey)
        #expect(preference.preferredTrack(in: tracks)?.id == "en-us")

        preference.save(tracks[2])
        #expect(preference.preferredTrack(in: tracks) == nil)

        preference.save(tracks[0])
        preference.save(nil)
        #expect(preference.preferredTrack(in: tracks) == nil)
    }

    @Test func remembersWhetherTheChosenTrackWasForced() throws {
        let suite = "subtitle-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preference = SubtitlePreference(defaults: defaults)
        let tracks = PlaybackSubtitleTrack.tracks(from: [
            wireTrack(id: "full", language: "en"),
            wireTrack(id: "forced", language: "en", isForced: true),
        ])

        preference.save(tracks[1])
        #expect(preference.preferredTrack(in: tracks)?.id == "forced")
        #expect(preference.preferredTrack(in: [tracks[0]]) == nil)

        preference.save(tracks[0])
        #expect(preference.preferredTrack(in: tracks)?.id == "full")
        #expect(preference.preferredTrack(in: [tracks[1]]) == nil)
    }

    @Test func foreignAudioShowsEnglishUntilTurnedOffDuringOne() throws {
        let suite = "subtitle-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preference = SubtitlePreference(defaults: defaults)
        let tracks = PlaybackSubtitleTrack.tracks(from: [
            wireTrack(id: "en-forced", language: "en", isForced: true),
            wireTrack(id: "en-us", language: "en-US"),
            wireTrack(id: "es", language: "es"),
        ])

        // Regular audio stays off; foreign audio starts on a full English track.
        #expect(preference.preferredTrack(in: tracks) == nil)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: true)?.id == "en-us")

        // A pick during foreign audio carries to the next foreign title only.
        preference.save(tracks[2], foreignAudio: true)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: true)?.id == "es")
        #expect(preference.preferredTrack(in: tracks) == nil)

        // Turning them off during foreign audio keeps them off for foreign titles.
        preference.save(nil, foreignAudio: true)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: true) == nil)
        preference.save(tracks[1], foreignAudio: true)
        #expect(preference.preferredTrack(in: tracks, foreignAudio: true)?.id == "en-us")
    }

    @Test func picksTheTrackForANewStream() throws {
        let suite = "subtitle-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preference = SubtitlePreference(defaults: defaults)
        let oldFile = PlaybackSubtitleTrack.tracks(from: [
            wireTrack(id: "old-en", language: "en"),
            wireTrack(id: "old-es", language: "es"),
        ])
        let newFile = PlaybackSubtitleTrack.tracks(from: [
            wireTrack(id: "new-en", language: "en"),
            wireTrack(id: "new-es", language: "es"),
        ])

        // A new foreign-language title starts on English.
        let first = preference.trackForNewStream(newFile, previous: nil, sameTitle: false, viewerPicked: false, foreignAudio: true)
        #expect(first?.id == "new-en")

        // A better copy of the same title keeps the language that was showing.
        let kept = preference.trackForNewStream(newFile, previous: oldFile[1], sameTitle: true, viewerPicked: false, foreignAudio: true)
        #expect(kept?.id == "new-es")

        // Off chosen by the viewer survives a swap, even for foreign audio.
        let off = preference.trackForNewStream(newFile, previous: nil, sameTitle: true, viewerPicked: true, foreignAudio: true)
        #expect(off == nil)
    }

    private func wireTrack(
        id: String,
        language: String,
        label: String = "",
        isForced: Bool = false,
        url: String = "https://storage.example.com/v1/stream/sub?token=t"
    ) -> Lumavault_Cinema_V1_SubtitleTrack {
        var track = Lumavault_Cinema_V1_SubtitleTrack()
        track.id = id
        track.language = language
        track.label = label
        track.isForced = isForced
        track.url = url
        return track
    }
}
