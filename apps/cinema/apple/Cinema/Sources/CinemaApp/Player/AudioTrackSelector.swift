#if os(iOS) || os(tvOS)
import AVFoundation
import CinemaCore
import Foundation

// Starts each file in the viewer's audio pick for the title, else its main audio, else its
// original language, and remembers the language when the viewer switches in AVKit's own audio menu.
@MainActor
final class AudioTrackSelector {
    // Called with the new language when the viewer switches audio.
    var onViewerSwitch: ((String) -> Void)?

    private let preference: TitleAudioPreference
    private var group: AVMediaSelectionGroup?
    private var choices: [AudioChoice] = []
    private var titleKey = ""
    private var currentLanguage = ""
    // The movie or episode currentLanguage belongs to.
    private var target: PlaybackTarget?
    private nonisolated(unsafe) var changeObserver: NSObjectProtocol?

    deinit {
        if let changeObserver {
            NotificationCenter.default.removeObserver(changeObserver)
        }
    }

    init(preference: TitleAudioPreference = TitleAudioPreference()) {
        self.preference = preference
    }

    // The language the stream should start in, before its audio options have loaded.
    private func expectedLanguage(for stream: ActivePlaybackStream, titleChoice: String?) -> String {
        AudioSelection.expectedLanguage(
            recorded: stream.audioTracks,
            titleChoice: titleChoice,
            mainAudioLanguage: stream.mainAudioLanguage,
            originalLanguage: stream.originalLanguage
        )
    }

    // Selects the starting audio option and returns the language now playing.
    func applyPreferred(to item: AVPlayerItem, stream: ActivePlaybackStream) async -> String {
        reset()
        let titleChoice = AudioSelection.titleChoice(
            saved: preference.language(forTitle: stream.titleKey),
            playing: target == stream.target ? currentLanguage : ""
        )
        target = stream.target
        titleKey = stream.titleKey
        currentLanguage = expectedLanguage(for: stream, titleChoice: titleChoice)
        guard let loaded = try? await item.asset.loadMediaSelectionGroup(for: .audible),
              !loaded.options.isEmpty else {
            return currentLanguage
        }
        group = loaded
        choices = AudioSelection.choices(
            playerLanguages: loaded.options.map(Self.language(of:)),
            recorded: stream.audioTracks
        )
        if let index = AudioSelection.preferredIndex(
            in: choices,
            titleChoice: titleChoice,
            mainAudioLanguage: stream.mainAudioLanguage,
            originalLanguage: stream.originalLanguage
        ) {
            // Set first so the change notification for this pick is not taken as the viewer's.
            currentLanguage = choices[index].language
            item.select(loaded.options[index], in: loaded)
        }
        observeChanges(of: item)
        return currentLanguage
    }

    func reset() {
        if let changeObserver {
            NotificationCenter.default.removeObserver(changeObserver)
            self.changeObserver = nil
        }
        group = nil
        choices = []
    }

    private func observeChanges(of item: AVPlayerItem) {
        changeObserver = Self.addSelectionObserver(for: item) { [weak self, weak item] in
            Task { @MainActor [weak self, weak item] in
                guard let self, let item else { return }
                self.handleSelectionChange(on: item)
            }
        }
    }

    private func handleSelectionChange(on item: AVPlayerItem) {
        guard let group,
              let selected = item.currentMediaSelection.selectedMediaOption(in: group),
              let index = group.options.firstIndex(of: selected),
              choices.indices.contains(index) else { return }
        let language = choices[index].language
        guard CinemaLanguage.base(language) != CinemaLanguage.base(currentLanguage) else { return }
        currentLanguage = language
        preference.save(language: language, forTitle: titleKey)
        onViewerSwitch?(language)
    }

    private static func language(of option: AVMediaSelectionOption) -> String {
        option.extendedLanguageTag ?? option.locale?.identifier ?? ""
    }

    // Kept nonisolated so Swift 6 adds no MainActor assertion to the notification callback.
    private nonisolated static func addSelectionObserver(
        for item: AVPlayerItem,
        onChange: @escaping @Sendable () -> Void
    ) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(
            forName: AVPlayerItem.mediaSelectionDidChangeNotification,
            object: item,
            queue: .main
        ) { _ in
            onChange()
        }
    }
}
#endif
