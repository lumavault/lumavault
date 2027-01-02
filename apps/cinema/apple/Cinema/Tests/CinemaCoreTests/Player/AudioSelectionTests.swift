import AVFoundation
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
        #expect(AudioSelection.preferredIndex(in: choices, titleChoice: "fr", mainAudioLanguage: "", originalLanguage: "ja") == 2)
        #expect(AudioSelection.preferredIndex(in: choices, titleChoice: nil, mainAudioLanguage: "", originalLanguage: "ja") == 1)
        #expect(AudioSelection.preferredIndex(in: choices, titleChoice: "de", mainAudioLanguage: "", originalLanguage: "ko") == 0)

        let untagged = [
            AudioChoice(language: "", isDefault: false),
            AudioChoice(language: "", isDefault: true),
        ]
        #expect(AudioSelection.preferredIndex(in: untagged, titleChoice: nil, mainAudioLanguage: "", originalLanguage: "ja") == 1)
        #expect(AudioSelection.preferredIndex(in: [], titleChoice: nil, mainAudioLanguage: "", originalLanguage: "ja") == nil)
    }

    // RRR: a Telugu movie whose main audio someone set to Hindi.
    @Test func picksTheMainAudioAfterTheTitleChoice() {
        func start(_ languages: [String], choice: String? = nil, main: String) -> String? {
            let choices = languages.enumerated().map { AudioChoice(language: $1, isDefault: $0 == 0) }
            return AudioSelection.preferredIndex(
                in: choices,
                titleChoice: choice,
                mainAudioLanguage: main,
                originalLanguage: "te"
            ).map { languages[$0] }
        }

        #expect(start(["te", "hi"], main: "hi") == "hi")
        #expect(start(["tel", "hin"], main: "hi") == "hin")
        #expect(start(["te", "hi"], choice: "te", main: "hi") == "te")
        // The viewer's pick is missing from this file, so the main audio is next.
        #expect(start(["te", "hi"], choice: "fr", main: "hi") == "hi")
        // A main audio the file lacks, or none saved, leaves the order as it was.
        #expect(start(["en", "te"], main: "hi") == "te")
        #expect(start(["fr", "en"], main: "hi") == "en")
        #expect(start(["hi", "te"], main: "") == "te")
    }

    @Test func aReloadKeepsThePlayingLanguage() {
        func reload(_ languages: [String], playing: String, choice: String? = nil) -> String? {
            AudioSelection.preferredIndex(
                in: languages.map { AudioChoice(language: $0, isDefault: false) },
                playing: playing,
                titleChoice: choice,
                mainAudioLanguage: "hi",
                originalLanguage: "te"
            ).map { languages[$0] }
        }

        #expect(reload(["hi", "te"], playing: "te") == "te")
        #expect(reload(["fr", "hi", "te"], playing: "te", choice: "fr") == "te")
        // The new copy lacks the playing language, so the viewer's pick is next.
        #expect(reload(["hi", "fr"], playing: "te", choice: "fr") == "fr")
        // Nothing known to be playing leaves the order as it was.
        #expect(reload(["te", "hi"], playing: "") == "hi")
        #expect(reload(["te", "hi"], playing: "und") == "hi")

        let recorded = [track(language: "hi", isDefault: true), track(language: "te", isDefault: false)]
        #expect(AudioSelection.expectedLanguage(recorded: recorded, playing: "te", titleChoice: nil, mainAudioLanguage: "hi", originalLanguage: "te") == "te")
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

    // An English E-AC-3 track with an AAC fallback and a French AAC track, as the API lists them:
    // each track sits in both groups under one NAME, so AVFoundation offers it once.
    @Test func offersEachTrackOnceAcrossTheStereoAndSurroundGroups() async throws {
        let loader = PlaylistLoader(body: Self.twoGroupMaster)
        let asset = AVURLAsset(url: try #require(URL(string: "cinematest://api/master.m3u8")))
        asset.resourceLoader.setDelegate(loader, queue: DispatchQueue(label: "audio-selection-tests"))
        let group = try #require(try await asset.loadMediaSelectionGroup(for: .audible))
        // The resource loader holds its delegate weakly, so keep it alive through the load.
        withExtendedLifetime(loader) {}
        let languages = group.options.map { $0.extendedLanguageTag ?? "" }
        #expect(languages == ["en", "fr"])

        let recorded = [track(language: "en", isDefault: true), track(language: "fr", isDefault: false)]
        #expect(AudioSelection.choices(playerLanguages: languages, recorded: recorded) == [
            AudioChoice(language: "en", isDefault: true),
            AudioChoice(language: "fr", isDefault: false),
        ])
    }

    @Test func expectsTheLanguageThePickWillLandOn() {
        let recorded = [track(language: "en", isDefault: true), track(language: "ja", isDefault: false)]
        #expect(AudioSelection.expectedLanguage(recorded: recorded, titleChoice: nil, mainAudioLanguage: "", originalLanguage: "ja") == "ja")
        #expect(AudioSelection.expectedLanguage(recorded: recorded, titleChoice: "en", mainAudioLanguage: "", originalLanguage: "ja") == "en")
        #expect(AudioSelection.expectedLanguage(recorded: [], titleChoice: nil, mainAudioLanguage: "", originalLanguage: "ko") == "ko")

        // English main audio on a Japanese title: subtitles for foreign audio stay off.
        #expect(AudioSelection.expectedLanguage(recorded: recorded, titleChoice: nil, mainAudioLanguage: "en", originalLanguage: "ja") == "en")
        #expect(AudioSelection.expectedLanguage(recorded: recorded, titleChoice: nil, mainAudioLanguage: "hi", originalLanguage: "ja") == "ja")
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

    private static let twoGroupMaster = """
        #EXTM3U
        #EXT-X-VERSION:7
        #EXT-X-INDEPENDENT-SEGMENTS
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",NAME="English (5.1)",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="6",URI="en-aac.m3u8"
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",NAME="French (Stereo)",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2",URI="fr.m3u8"
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="surround",NAME="English (5.1)",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="6",URI="en-eac3.m3u8"
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="surround",NAME="French (Stereo)",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2",URI="fr.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=2400000,CODECS="avc1.64001F,mp4a.40.2",RESOLUTION=1280x720,VIDEO-RANGE=SDR,AUDIO="stereo"
        video.m3u8
        #EXT-X-STREAM-INF:BANDWIDTH=2800000,CODECS="avc1.64001F,ec-3,mp4a.40.2",RESOLUTION=1280x720,VIDEO-RANGE=SDR,AUDIO="surround"
        video.m3u8

        """

    private func track(language: String, isDefault: Bool) -> Lumavault_Cinema_V1_AudioTrack {
        var track = Lumavault_Cinema_V1_AudioTrack()
        track.language = language
        track.isDefault = isDefault
        return track
    }
}

// Serves a master playlist under a custom scheme, since AVFoundation reads HLS only over a loader
// or HTTP, never from a file URL.
private final class PlaylistLoader: NSObject, AVAssetResourceLoaderDelegate, Sendable {
    private let body: Data

    init(body: String) {
        self.body = Data(body.utf8)
    }

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader,
        shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest
    ) -> Bool {
        loadingRequest.contentInformationRequest?.contentType = "public.m3u-playlist"
        loadingRequest.contentInformationRequest?.contentLength = Int64(body.count)
        loadingRequest.dataRequest?.respond(with: body)
        loadingRequest.finishLoading()
        return true
    }
}
