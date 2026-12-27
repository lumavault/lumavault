#if os(iOS) || os(tvOS)
import AVFoundation
import CinemaCore
import Foundation

// Steps in on the system's subtitle choice for the app's own rules, and remembers the tracks
// the viewer picks in AVKit's own menu. The system draws the subtitles, so they also show over
// AirPlay and in picture-in-picture.
@MainActor
final class SubtitleTrackSelector {
    private var rules: SubtitleRules
    private var group: AVMediaSelectionGroup?
    private weak var item: AVPlayerItem?
    private weak var loadingItem: AVPlayerItem?
    private nonisolated(unsafe) var changeObserver: NSObjectProtocol?

    deinit {
        if let changeObserver {
            NotificationCenter.default.removeObserver(changeObserver)
        }
    }

    init(preference: SubtitlePreference = SubtitlePreference()) {
        rules = SubtitleRules(preference: preference)
    }

    // Applies the starting choice once the item is ready and its audio is chosen.
    func start(on item: AVPlayerItem, audioLanguage: String, sameTitle: Bool) async {
        detach()
        loadingItem = item
        let loaded = try? await item.asset.loadMediaSelectionGroup(for: .legible)
        guard loadingItem === item else { return }
        loadingItem = nil
        let options = loaded?.options ?? []
        let selection = rules.start(
            tracks: options.map(Self.track(of:)),
            audioLanguage: audioLanguage,
            sameTitle: sameTitle
        )
        guard let loaded, !options.isEmpty else { return }
        group = loaded
        self.item = item
        apply(selection)
        observeChanges(of: item)
    }

    func audioLanguageChanged(_ language: String) {
        guard item != nil, let selection = rules.audioChanged(to: language) else { return }
        apply(selection)
    }

    // Stops following the current item; the choice it showed carries to the next stream.
    func detach() {
        if let changeObserver {
            NotificationCenter.default.removeObserver(changeObserver)
            self.changeObserver = nil
        }
        group = nil
        item = nil
        loadingItem = nil
    }

    // The player closed, so the next stream starts a new title.
    func reset() {
        detach()
        rules.reset()
    }

    private func apply(_ selection: SubtitleSelection) {
        guard let item, let group else { return }
        switch selection {
        case .automatic:
            item.selectMediaOptionAutomatically(in: group)
        case .chosen(let track):
            let index = track.flatMap { rules.tracks.firstIndex(of: $0) }
            item.select(index.map { group.options[$0] }, in: group)
        }
    }

    private func observeChanges(of item: AVPlayerItem) {
        changeObserver = Self.addSelectionObserver(for: item) { [weak self, weak item] in
            Task { @MainActor [weak self, weak item] in
                guard let self, let item, item === self.item else { return }
                self.handleSelectionChange(on: item)
            }
        }
    }

    private func handleSelectionChange(on item: AVPlayerItem) {
        guard let group else { return }
        let selection = item.currentMediaSelection
        if selection.mediaSelectionCriteriaCanBeAppliedAutomatically(to: group) {
            rules.playerChanged(to: .automatic)
            return
        }
        let index = selection.selectedMediaOption(in: group).flatMap { group.options.firstIndex(of: $0) }
        rules.playerChanged(to: .chosen(index.map { rules.tracks[$0] }))
    }

    private static func track(of option: AVMediaSelectionOption) -> SubtitleOption {
        SubtitleOption(
            name: option.displayName,
            language: option.extendedLanguageTag ?? option.locale?.identifier ?? "",
            isForced: option.hasMediaCharacteristic(.containsOnlyForcedSubtitles)
        )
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
