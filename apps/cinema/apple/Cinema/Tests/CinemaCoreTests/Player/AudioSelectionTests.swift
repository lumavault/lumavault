import CinemaCore
import Foundation
import LumaVaultSDK
import Testing

@Suite
struct AudioSelectionTests {
    @Test func normalizesLanguageTags() {
        #expect(CinemaLanguage.base("pt-BR") == "pt")
        #expect(CinemaLanguage.base("eng") == "en")
        #expect(CinemaLanguage.base("ja_JP") == "ja")
        #expect(CinemaLanguage.base("ger") == "de")
        #expect(CinemaLanguage.base("fre") == "fr")
        #expect(CinemaLanguage.base("und") == "")
        #expect(CinemaLanguage.base("") == "")
        #expect(CinemaLanguage.isForeign("jpn"))
        #expect(!CinemaLanguage.isForeign("en-US"))
        #expect(!CinemaLanguage.isForeign(""))
    }

    @Test func picksTitleChoiceThenOriginalThenEnglishThenDefault() {
        let choices = [
            AudioChoice(language: "en", isDefault: true),
            AudioChoice(language: "ja", isDefault: false),
            AudioChoice(language: "fr", isDefault: false),
        ]
        #expect(AudioSelection.preferredIndex(in: choices, titleChoice: "fr", originalLanguage: "ja") == 2)
        #expect(AudioSelection.preferredIndex(in: choices, titleChoice: nil, originalLanguage: "ja") == 1)
        #expect(AudioSelection.preferredIndex(in: choices, titleChoice: "de", originalLanguage: "ko") == 0)

        let untagged = [
            AudioChoice(language: "", isDefault: false),
            AudioChoice(language: "", isDefault: true),
        ]
        #expect(AudioSelection.preferredIndex(in: untagged, titleChoice: nil, originalLanguage: "ja") == 1)
        #expect(AudioSelection.preferredIndex(in: [], titleChoice: nil, originalLanguage: "ja") == nil)
    }

    @Test func borrowsRecordedMetadataForUntaggedOptions() {
        let recorded = [track(language: "ja", isDefault: false), track(language: "en", isDefault: true)]
        let choices = AudioSelection.choices(playerLanguages: ["", "en"], recorded: recorded)
        #expect(choices == [AudioChoice(language: "ja", isDefault: false), AudioChoice(language: "en", isDefault: true)])

        // Counts that differ cannot be lined up, so the player's own tags stand.
        let unmatched = AudioSelection.choices(playerLanguages: ["", "en", "fr"], recorded: recorded)
        #expect(unmatched.map(\.language) == ["", "en", "fr"])

        // Undetermined tags count as untagged.
        let undetermined = AudioSelection.choices(playerLanguages: ["und", "en"], recorded: recorded)
        #expect(undetermined.first?.language == "ja")
    }

    @Test func expectsTheLanguageThePickWillLandOn() {
        let recorded = [track(language: "en", isDefault: true), track(language: "ja", isDefault: false)]
        #expect(AudioSelection.expectedLanguage(recorded: recorded, titleChoice: nil, originalLanguage: "ja") == "ja")
        #expect(AudioSelection.expectedLanguage(recorded: recorded, titleChoice: "en", originalLanguage: "ja") == "en")
        #expect(AudioSelection.expectedLanguage(recorded: [], titleChoice: nil, originalLanguage: "ko") == "ko")
    }

    @Test func fileLanguageFollowsDefaultTrackThenOriginal() {
        #expect(AudioSelection.fileLanguage(recorded: [track(language: "ja", isDefault: false), track(language: "en", isDefault: true)], originalLanguage: "ja") == "en")
        #expect(AudioSelection.fileLanguage(recorded: [track(language: "", isDefault: false)], originalLanguage: "ko") == "ko")
        #expect(AudioSelection.fileLanguage(recorded: [], originalLanguage: "ko") == "ko")
    }

    @Test func remembersAudioChoicePerTitleAndDropsOldest() throws {
        let suite = "audio-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preference = TitleAudioPreference(defaults: defaults)

        #expect(preference.language(forTitle: "movie:1") == nil)
        preference.save(language: "jpn", forTitle: "movie:1")
        #expect(preference.language(forTitle: "movie:1") == "ja")
        preference.save(language: "fr-CA", forTitle: "movie:1")
        #expect(preference.language(forTitle: "movie:1") == "fr")

        for index in 0..<TitleAudioPreference.maxTitles {
            preference.save(language: "en", forTitle: "series:\(index)")
        }
        #expect(preference.language(forTitle: "movie:1") == nil)
        #expect(preference.language(forTitle: "series:0") == "en")
    }

    private func track(language: String, isDefault: Bool) -> Lumavault_Cinema_V1_AudioTrack {
        var track = Lumavault_Cinema_V1_AudioTrack()
        track.language = language
        track.isDefault = isDefault
        return track
    }
}
