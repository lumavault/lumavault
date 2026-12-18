#if os(iOS) || os(tvOS)
import AVFoundation
import AVKit
import CinemaCore
import Foundation
import Observation
import UIKit

// Shows the library's WebVTT subtitle tracks. The tracks are separate files, not part of the
// video, so AVPlayer never lists them: this draws the chosen track's cues over the video, and
// offers the tracks in the transport bar on Apple TV or in a captions button on iPhone and iPad.
@Observable
@MainActor
final class SubtitleOverlayController {
    #if os(tvOS)
    private static let fontSize: CGFloat = 44
    private static let bottomInset: CGFloat = 70
    #else
    private static let fontSize: CGFloat = 20
    private static let bottomInset: CGFloat = 36
    // The captions button hides after this long without a tap while playing, like AVKit's own.
    private static let buttonHideSeconds: Double = 4
    #endif
    private static let cueRefreshSeconds = 0.1
    private static let maxWidthRatio: CGFloat = 0.8

    private(set) var tracks: [PlaybackSubtitleTrack] = []
    private(set) var activeTrackID: String?
    #if os(iOS)
    private(set) var isButtonVisible = true
    #endif

    @ObservationIgnored private let player: AVPlayer
    @ObservationIgnored private weak var controller: AVPlayerViewController?
    @ObservationIgnored private let preference: SubtitlePreference
    @ObservationIgnored private let label = UILabel()
    @ObservationIgnored private var cues: [SubtitleCue] = []
    @ObservationIgnored private var foreignAudio = false
    // Once the viewer picks a track for this title, an audio switch no longer changes it.
    @ObservationIgnored private var viewerPicked = false
    @ObservationIgnored private nonisolated(unsafe) var timeObserver: Any?
    @ObservationIgnored private nonisolated(unsafe) var loadTask: Task<Void, Never>?
    #if os(iOS)
    @ObservationIgnored private nonisolated(unsafe) var hideTask: Task<Void, Never>?
    @ObservationIgnored private var tapToggle: TapToggle?
    #endif

    deinit {
        loadTask?.cancel()
        #if os(iOS)
        hideTask?.cancel()
        #endif
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
        }
    }

    init(
        player: AVPlayer,
        controller: AVPlayerViewController,
        preference: SubtitlePreference = SubtitlePreference()
    ) {
        self.player = player
        self.controller = controller
        self.preference = preference
        configureLabel()
        #if os(iOS)
        installTapToShow()
        #endif
    }

    // Called for every new stream. A new link or a better copy of the same title keeps the
    // playing track's language, and a new title starts from the viewer's saved choice.
    func setTracks(_ newTracks: [PlaybackSubtitleTrack], audioLanguage: String, sameTitle: Bool) {
        let previous = tracks.first { $0.id == activeTrackID }
        tracks = newTracks
        foreignAudio = CinemaLanguage.isForeign(audioLanguage)
        if !sameTitle {
            viewerPicked = false
        }
        let kept = previous.flatMap { old in
            newTracks.first { $0.id == old.id }
                ?? newTracks.first { $0.language == old.language && $0.isForced == old.isForced }
        }
        if sameTitle, previous != nil || viewerPicked {
            activate(kept)
        } else {
            activate(preference.preferredTrack(in: newTracks, foreignAudio: foreignAudio))
        }
    }

    // Follows the audio language unless the viewer already chose subtitles for this title.
    func audioLanguageChanged(_ language: String) {
        let foreign = CinemaLanguage.isForeign(language)
        guard foreign != foreignAudio else { return }
        foreignAudio = foreign
        guard !viewerPicked else { return }
        activate(preference.preferredTrack(in: tracks, foreignAudio: foreign))
    }

    func select(_ track: PlaybackSubtitleTrack?) {
        viewerPicked = true
        preference.save(track, foreignAudio: foreignAudio)
        activate(track)
    }

    func teardown() {
        tracks = []
        activate(nil)
    }

    #if os(iOS)
    // Shows the captions button, then hides it again after a pause in taps while playing.
    func showButton() {
        isButtonVisible = true
        hideTask?.cancel()
        hideTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.buttonHideSeconds))
            guard !Task.isCancelled, let self else { return }
            if self.player.timeControlStatus == .playing {
                self.isButtonVisible = false
            }
        }
    }

    private func installTapToShow() {
        guard let view = controller?.view else { return }
        let toggle = TapToggle { [weak self] in
            self?.toggleButton()
        }
        let tap = UITapGestureRecognizer(target: toggle, action: #selector(TapToggle.handle))
        tap.cancelsTouchesInView = false
        tap.delegate = toggle
        view.addGestureRecognizer(tap)
        tapToggle = toggle
        showButton()
    }

    private func toggleButton() {
        if isButtonVisible {
            hideTask?.cancel()
            isButtonVisible = false
        } else {
            showButton()
        }
    }
    #endif

    private func activate(_ track: PlaybackSubtitleTrack?) {
        loadTask?.cancel()
        loadTask = nil
        activeTrackID = track?.id
        cues = []
        label.text = nil
        stopObservingTime()
        #if os(tvOS)
        rebuildMenu()
        #endif

        guard let track else { return }
        loadTask = Task { [weak self] in
            let loaded = try? await URLSession.shared.data(from: track.url)
            guard !Task.isCancelled, let self, self.activeTrackID == track.id else { return }
            // A track that fails to load goes back to Off, so the menu never shows a track
            // as playing while nothing is drawn. The saved language is left alone.
            guard let (data, response) = loaded,
                  (response as? HTTPURLResponse)?.statusCode == 200 else {
                self.activate(nil)
                return
            }
            self.cues = WebVTT.parse(String(decoding: data, as: UTF8.self))
            // The time observer is silent while paused, so draw the current cue once now.
            self.render(at: CMTimeGetSeconds(self.player.currentTime()))
            self.startObservingTime()
        }
    }

    #if os(tvOS)
    private func rebuildMenu() {
        guard let controller else { return }
        guard !tracks.isEmpty else {
            controller.transportBarCustomMenuItems = []
            return
        }
        let off = UIAction(title: "Off", state: activeTrackID == nil ? .on : .off) { [weak self] _ in
            self?.select(nil)
        }
        let choices = tracks.map { track in
            UIAction(
                title: track.displayName,
                state: track.id == activeTrackID ? .on : .off
            ) { [weak self] _ in
                self?.select(track)
            }
        }
        controller.transportBarCustomMenuItems = [
            UIMenu(
                title: "Subtitles",
                image: UIImage(systemName: "captions.bubble"),
                children: [off] + choices
            ),
        ]
    }
    #endif

    private func configureLabel() {
        label.numberOfLines = 0
        label.textAlignment = .center
        label.textColor = .white
        label.font = .systemFont(ofSize: Self.fontSize, weight: .semibold)
        label.layer.shadowColor = UIColor.black.cgColor
        label.layer.shadowOpacity = 1
        label.layer.shadowRadius = 4
        label.layer.shadowOffset = .zero
        label.translatesAutoresizingMaskIntoConstraints = false

        controller?.loadViewIfNeeded()
        guard let overlay = controller?.contentOverlayView else { return }
        overlay.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            label.bottomAnchor.constraint(equalTo: overlay.bottomAnchor, constant: -Self.bottomInset),
            label.widthAnchor.constraint(
                lessThanOrEqualTo: overlay.widthAnchor,
                multiplier: Self.maxWidthRatio
            ),
        ])
    }

    private func startObservingTime() {
        guard timeObserver == nil else { return }
        let interval = CMTime(seconds: Self.cueRefreshSeconds, preferredTimescale: 600)
        timeObserver = Self.addPeriodicTimeObserver(player: player, interval: interval) { [weak self] seconds in
            Task { @MainActor [weak self] in
                self?.render(at: seconds)
            }
        }
    }

    private func render(at seconds: TimeInterval) {
        guard seconds.isFinite else { return }
        let text = WebVTT.text(at: seconds, in: cues)
        if label.text != text {
            label.text = text
        }
    }

    private func stopObservingTime() {
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
            self.timeObserver = nil
        }
    }

    // Kept nonisolated so Swift 6 adds no MainActor assertion to the AVFoundation callback.
    private nonisolated static func addPeriodicTimeObserver(
        player: AVPlayer,
        interval: CMTime,
        onTick: @escaping @Sendable (TimeInterval) -> Void
    ) -> Any {
        player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { time in
            let seconds = CMTimeGetSeconds(time)
            if seconds.isFinite {
                onTick(seconds)
            }
        }
    }
}

#if os(iOS)
// Lets a tap on the player toggle the captions button without taking the tap from AVKit.
private final class TapToggle: NSObject, UIGestureRecognizerDelegate {
    private let action: @MainActor () -> Void

    init(action: @escaping @MainActor () -> Void) {
        self.action = action
    }

    @MainActor @objc func handle() {
        action()
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
        true
    }
}
#endif
#endif
