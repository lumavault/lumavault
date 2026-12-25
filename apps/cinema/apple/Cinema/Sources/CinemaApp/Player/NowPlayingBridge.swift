#if os(iOS)
import AVFoundation
import CinemaCore
import MediaPlayer
import UIKit

// Puts the title on the lock screen and in Control Centre, takes the play, pause, skip and
// scrub commands sent from there and from headphone buttons, and reports the audio system's
// interruptions. The system reads position, duration and speed from the player itself.
@MainActor
final class NowPlayingBridge {
    var onPlay: (() -> Void)?
    var onPause: (() -> Void)?
    // The single button on a headset.
    var onTogglePlayPause: (() -> Void)?
    // Forward, or back for a negative amount.
    var onSkip: ((Int64) -> Void)?
    var onSeek: ((UInt64) -> Void)?
    // Called when an interruption such as a phone call ends and the system says to play on.
    var onResumeAfterInterruption: (() -> Void)?
    // Called when the output the title played through goes away, such as unplugged headphones.
    var onOutputRemoved: (() -> Void)?

    // Nil once the player closed, which takes the title off the lock screen.
    private var session: MPNowPlayingSession?
    private var commandTargets: [(command: MPRemoteCommand, target: Any)] = []
    private var artworkTask: Task<Void, Never>?
    // Counts the titles shown, so artwork that loads late is not put on a later title.
    private var showCount = 0

    private nonisolated(unsafe) var interruptionObserver: NSObjectProtocol?
    private nonisolated(unsafe) var routeObserver: NSObjectProtocol?

    init(player: AVPlayer) {
        let session = MPNowPlayingSession(players: [player])
        session.automaticallyPublishesNowPlayingInfo = true
        self.session = session
        addCommands(to: session.remoteCommandCenter)
        interruptionObserver = Self.addInterruptionObserver { [weak self] in
            self?.onResumeAfterInterruption?()
        }
        routeObserver = Self.addRouteObserver { [weak self] in
            self?.onOutputRemoved?()
        }
    }

    deinit {
        artworkTask?.cancel()
        if let interruptionObserver {
            NotificationCenter.default.removeObserver(interruptionObserver)
        }
        if let routeObserver {
            NotificationCenter.default.removeObserver(routeObserver)
        }
    }

    // Shows the title and episode line for the item about to play, and its artwork once loaded.
    func show(title: String, subtitle: String?, artworkURL: String, on item: AVPlayerItem) {
        guard let session else { return }
        showCount += 1
        let show = showCount
        var info: [String: Any] = [MPMediaItemPropertyTitle: title]
        // The lock screen draws the artist as the line under the title.
        if let subtitle, !subtitle.isEmpty {
            info[MPMediaItemPropertyArtist] = subtitle
        }
        item.nowPlayingInfo = info
        session.becomeActiveIfPossible()
        let titleInfo = info

        artworkTask?.cancel()
        guard !artworkURL.isEmpty else { return }
        artworkTask = Task { [weak self, weak item] in
            guard let image = await Self.loadArtwork(artworkURL), !Task.isCancelled else { return }
            guard let self, self.showCount == show, self.session != nil, let item else { return }
            var info = titleInfo
            info[MPMediaItemPropertyArtwork] = Self.makeArtwork(image)
            item.nowPlayingInfo = info
        }
    }

    // Takes the title and its commands off the lock screen and Control Centre for good.
    func clear() {
        artworkTask?.cancel()
        artworkTask = nil
        for (command, target) in commandTargets {
            command.removeTarget(target)
        }
        commandTargets = []
        session?.automaticallyPublishesNowPlayingInfo = false
        session?.nowPlayingInfoCenter.nowPlayingInfo = nil
        session = nil
    }

    private func addCommands(to center: MPRemoteCommandCenter) {
        let skipSeconds = Double(PlayerControlsConstants.skipIntervalMs) / 1000
        center.skipForwardCommand.preferredIntervals = [NSNumber(value: skipSeconds)]
        center.skipBackwardCommand.preferredIntervals = [NSNumber(value: skipSeconds)]

        handle(center.playCommand) { bridge, _ in bridge.onPlay?() }
        handle(center.pauseCommand) { bridge, _ in bridge.onPause?() }
        handle(center.togglePlayPauseCommand) { bridge, _ in bridge.onTogglePlayPause?() }
        handle(center.skipForwardCommand) { bridge, _ in
            bridge.onSkip?(PlayerControlsConstants.skipIntervalMs)
        }
        handle(center.skipBackwardCommand) { bridge, _ in
            bridge.onSkip?(-PlayerControlsConstants.skipIntervalMs)
        }
        handle(center.changePlaybackPositionCommand) { bridge, seconds in
            guard let seconds, seconds.isFinite else { return }
            bridge.onSeek?(UInt64(max(0, seconds) * 1000))
        }
    }

    private func handle(
        _ command: MPRemoteCommand,
        _ action: @escaping @MainActor @Sendable (NowPlayingBridge, TimeInterval?) -> Void
    ) {
        let target = Self.addTarget(to: command) { [weak self] seconds in
            guard let self else { return }
            action(self, seconds)
        }
        commandTargets.append((command, target))
    }

    // The system may call a command handler off the main thread, so the handler is built
    // outside the main actor and hops to it. The position is read first, while the event lasts.
    private nonisolated static func addTarget(
        to command: MPRemoteCommand,
        action: @escaping @MainActor @Sendable (TimeInterval?) -> Void
    ) -> Any {
        command.addTarget { event in
            let seconds = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime
            Task { @MainActor in
                action(seconds)
            }
            return .success
        }
    }

    // A phone call or an alarm pauses the player by itself. This reports only the end of one
    // that the system says playback should carry on from.
    private nonisolated static func addInterruptionObserver(
        onResume: @escaping @MainActor @Sendable () -> Void
    ) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: nil
        ) { notification in
            let info = notification.userInfo
            guard let typeValue = info?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: typeValue) == .ended,
                  let optionsValue = info?[AVAudioSessionInterruptionOptionKey] as? UInt,
                  AVAudioSession.InterruptionOptions(rawValue: optionsValue).contains(.shouldResume)
            else { return }
            Task { @MainActor in
                onResume()
            }
        }
    }

    private nonisolated static func addRouteObserver(
        onOutputRemoved: @escaping @MainActor @Sendable () -> Void
    ) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: nil,
            queue: nil
        ) { notification in
            guard let reasonValue = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  AVAudioSession.RouteChangeReason(rawValue: reasonValue) == .oldDeviceUnavailable
            else { return }
            Task { @MainActor in
                onOutputRemoved()
            }
        }
    }

    // A download's poster is a file on the device; streamed art is a signed link.
    private nonisolated static func loadArtwork(_ urlString: String) async -> UIImage? {
        let data: Data?
        if let url = URL(string: urlString), url.isFileURL {
            data = await Task.detached(priority: .utility) { try? Data(contentsOf: url) }.value
        } else {
            data = await SignedArtLoader.shared.loadData(for: urlString)
        }
        guard let data else { return nil }
        return await Task.detached(priority: .utility) { UIImage(data: data) }.value
    }

    // The system asks for the image off the main thread, so the closure that hands it over is
    // built outside the main actor.
    private nonisolated static func makeArtwork(_ image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }
}
#endif
