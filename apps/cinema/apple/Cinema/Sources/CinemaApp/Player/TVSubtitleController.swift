#if os(tvOS)
import AVFoundation
import AVKit
import CinemaCore
import Foundation
import UIKit

// Shows the library's WebVTT subtitle tracks on Apple TV. The tracks are separate files, not
// part of the video, so AVPlayer never lists them: this adds a Subtitles menu to the transport
// bar and draws the chosen track's cues over the video.
@MainActor
final class TVSubtitleController {
    private static let cueRefreshSeconds = 0.1
    private static let fontSize: CGFloat = 44
    private static let bottomInset: CGFloat = 70
    private static let maxWidthRatio: CGFloat = 0.8

    private let player: AVPlayer
    private weak var controller: AVPlayerViewController?
    private let preference: SubtitlePreference
    private let label = UILabel()

    private var tracks: [PlaybackSubtitleTrack] = []
    private var activeTrackID: String?
    private var cues: [SubtitleCue] = []
    private nonisolated(unsafe) var timeObserver: Any?
    private nonisolated(unsafe) var loadTask: Task<Void, Never>?

    deinit {
        loadTask?.cancel()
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
    }

    // Called for every new stream. A refreshed link for the same title keeps the playing track,
    // and a new title starts in the viewer's saved language, if any.
    func setTracks(_ newTracks: [PlaybackSubtitleTrack]) {
        tracks = newTracks
        let current = newTracks.first { $0.id == activeTrackID }
        activate(current ?? preference.preferredTrack(in: newTracks))
    }

    func teardown() {
        tracks = []
        activate(nil)
    }

    private func select(_ track: PlaybackSubtitleTrack?) {
        preference.save(track)
        activate(track)
    }

    private func activate(_ track: PlaybackSubtitleTrack?) {
        loadTask?.cancel()
        loadTask = nil
        activeTrackID = track?.id
        cues = []
        label.text = nil
        stopObservingTime()
        rebuildMenu()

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
#endif
