#if os(iOS) || os(tvOS)
import AVFoundation
import CinemaCore
import Foundation

// Starts each file in the viewer's audio pick for the title, else its original language, and
// remembers the language when the viewer switches, in AVKit's own audio menu or in the app's.
@MainActor
final class AudioTrackSelector {
    // Called with the new language when the viewer switches audio.
    var onViewerSwitch: ((String) -> Void)?
    // Called when the track list or the playing track changes.
    var onChange: (() -> Void)?

    // The tracks the viewer can switch between, as the player names them. Empty until they load.
    private(set) var trackNames: [String] = []
    private(set) var selectedIndex: Int?

    private let preference: TitleAudioPreference
    private var group: AVMediaSelectionGroup?
    private weak var item: AVPlayerItem?
    private weak var loadingItem: AVPlayerItem?
    private var choices: [AudioChoice] = []
    private var titleKey = ""
    private var currentLanguage = ""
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
    private func expectedLanguage(for stream: ActivePlaybackStream) -> String {
        AudioSelection.expectedLanguage(
            recorded: stream.audioTracks,
            titleChoice: preference.language(forTitle: stream.titleKey),
            originalLanguage: stream.originalLanguage
        )
    }

    // Selects the starting audio option and returns the language now playing.
    func applyPreferred(to item: AVPlayerItem, stream: ActivePlaybackStream) async -> String {
        reset()
        titleKey = stream.titleKey
        currentLanguage = expectedLanguage(for: stream)
        loadingItem = item
        let loaded = try? await item.asset.loadMediaSelectionGroup(for: .audible)
        // A newer stream may have arrived while the options loaded, and this one is then dropped.
        guard loadingItem === item else { return currentLanguage }
        loadingItem = nil
        guard let loaded, !loaded.options.isEmpty else { return currentLanguage }
        group = loaded
        self.item = item
        trackNames = loaded.options.map(\.displayName)
        choices = AudioSelection.choices(
            playerLanguages: loaded.options.map(Self.language(of:)),
            recorded: stream.audioTracks
        )
        if let index = AudioSelection.preferredIndex(
            in: choices,
            titleChoice: preference.language(forTitle: stream.titleKey),
            originalLanguage: stream.originalLanguage
        ) {
            // Set first so the change notification for this pick is not taken as the viewer's.
            currentLanguage = choices[index].language
            item.select(loaded.options[index], in: loaded)
            selectedIndex = index
        } else {
            selectedIndex = Self.selectedIndex(on: item, in: loaded)
        }
        observeChanges(of: item)
        onChange?()
        return currentLanguage
    }

    // The viewer picked a track in the app's own menu. It is remembered as a pick in AVKit's
    // menu is.
    func pick(_ index: Int) {
        guard let item, let group, group.options.indices.contains(index), index != selectedIndex else { return }
        item.select(group.options[index], in: group)
        selectionChanged(to: index)
    }

    func reset() {
        if let changeObserver {
            NotificationCenter.default.removeObserver(changeObserver)
            self.changeObserver = nil
        }
        group = nil
        item = nil
        loadingItem = nil
        choices = []
        trackNames = []
        selectedIndex = nil
        onChange?()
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
        guard let group, let index = Self.selectedIndex(on: item, in: group) else { return }
        selectionChanged(to: index)
    }

    private func selectionChanged(to index: Int) {
        guard choices.indices.contains(index) else { return }
        if index != selectedIndex {
            selectedIndex = index
            onChange?()
        }
        let language = choices[index].language
        guard CinemaLanguage.base(language) != CinemaLanguage.base(currentLanguage) else { return }
        currentLanguage = language
        preference.save(language: language, forTitle: titleKey)
        onViewerSwitch?(language)
    }

    private static func selectedIndex(on item: AVPlayerItem, in group: AVMediaSelectionGroup) -> Int? {
        item.currentMediaSelection.selectedMediaOption(in: group).flatMap { group.options.firstIndex(of: $0) }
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
