import AVFoundation
import AVKit
import CinemaCore
import Foundation
import SwiftUI

#if os(iOS)
import UIKit

// Bridges AVPlayerViewControllerDelegate callbacks to AVPlayerHostController.
@MainActor
private final class PlayerControllerDelegateProxy: NSObject, @preconcurrency AVPlayerViewControllerDelegate {
    weak var owner: AVPlayerHostController?

    func playerViewControllerWillStartPictureInPicture(_ playerViewController: AVPlayerViewController) {
        owner?.handleWillStartPictureInPicture()
    }

    func playerViewController(
        _ playerViewController: AVPlayerViewController,
        restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void
    ) {
        owner?.handleRestoreFromPictureInPicture(completion: completionHandler)
    }

    func playerViewControllerDidStopPictureInPicture(_ playerViewController: AVPlayerViewController) {
        owner?.handleDidStopPictureInPicture()
    }
}

// Owns AVPlayer and AVPlayerViewController and is retained by CinemaPlayerCoordinator so
// active playback survives fullScreenCover dismissal during Picture-in-Picture.
@MainActor
final class AVPlayerHostController {
    let model: CinemaPlayerSessionModel
    let player: AVPlayer
    let controller: AVPlayerViewController

    private weak var coordinator: CinemaPlayerCoordinator?
    private let delegateProxy = PlayerControllerDelegateProxy()
    private let audio = AudioTrackSelector()
    private let subtitles = SubtitleTrackSelector()
    private var loadedGeneration: Int?
    private var loadedTitleKey: String?
    private var handledReadyGeneration: Int?
    private var wantsAutoPlay = true
    private var itemStatusObservation: NSKeyValueObservation?
    private var timeControlObservation: NSKeyValueObservation?
    private var isRestoringFromPiP = false
    private var hasTornDown = false

    private nonisolated(unsafe) var timeObserver: Any?
    private nonisolated(unsafe) var endObserver: NSObjectProtocol?
    private nonisolated(unsafe) var failedToEndObserver: NSObjectProtocol?
    private nonisolated(unsafe) var countdownTask: Task<Void, Never>?
    private nonisolated(unsafe) var artworkTask: Task<Void, Never>?

    deinit {
        countdownTask?.cancel()
        artworkTask?.cancel()
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
        }
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        if let failedToEndObserver {
            NotificationCenter.default.removeObserver(failedToEndObserver)
        }
        player.pause()
    }

    private nonisolated static let audioSessionQueue = DispatchQueue(
        label: "xyz.lumavault.cinema.audio-session",
        qos: .userInitiated
    )
    private nonisolated(unsafe) static var isAudioSessionCategoryConfigured = false

    // Configures and activates AVAudioSession off the main thread so blocking audiomxd IPC
    // never stalls player presentation or tap animations.
    nonisolated static func prepareAudioSessionAsync() {
        audioSessionQueue.async {
            let audioSession = AVAudioSession.sharedInstance()
            if !isAudioSessionCategoryConfigured {
                // LongFormVideo route sharing policy enables AirPlay 2 video routing to Apple TV and TVs.
                if (try? audioSession.setCategory(
                    .playback,
                    mode: .moviePlayback,
                    policy: .longFormVideo,
                    options: []
                )) != nil {
                    isAudioSessionCategoryConfigured = true
                }
            }
            try? audioSession.setActive(true)
        }
    }

    init(model: CinemaPlayerSessionModel, coordinator: CinemaPlayerCoordinator) {
        self.model = model
        self.coordinator = coordinator
        self.player = AVPlayer()
        self.controller = AVPlayerViewController()

        delegateProxy.owner = self
        Self.prepareAudioSessionAsync()
        player.allowsExternalPlayback = true
        player.usesExternalPlaybackWhileExternalScreenIsActive = true

        controller.player = player
        controller.delegate = delegateProxy
        controller.allowsPictureInPicturePlayback = true
        controller.canStartPictureInPictureAutomaticallyFromInline = true
        // Leave updatesNowPlayingInfoCenter enabled and supply AVPlayerItem.externalMetadata.
        controller.updatesNowPlayingInfoCenter = true
        controller.entersFullScreenWhenPlaybackBegins = false
        controller.exitsFullScreenWhenPlaybackEnds = false

        installObservers()
        audio.onViewerSwitch = { [weak self] language in
            self?.subtitles.audioLanguageChanged(language)
        }
        observeQualityCap()
    }

    // The Account sheet can change the quality while a title plays in Picture in Picture.
    private func observeQualityCap() {
        withObservationTracking {
            _ = model.qualityCap.cap
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, !self.hasTornDown else { return }
                self.observeQualityCap()
                await self.model.reloadForQualityCap()
                self.applyCurrentStream()
            }
        }
    }

    // The player view applies new streams, but it is gone during Picture in Picture.
    private func applyCurrentStream() {
        guard !hasTornDown, let stream = model.currentStream else { return }
        applyStreamIfNeeded(stream)
    }

    var needsAutoPlayStart: Bool {
        wantsAutoPlay
            && !hasTornDown
            && player.currentItem != nil
            && (model.isItemReady || model.pendingSeekMs == 0)
            && player.timeControlStatus == .paused
    }

    func applyStreamIfNeeded(_ stream: ActivePlaybackStream) {
        guard loadedGeneration != stream.generation else { return }
        loadedGeneration = stream.generation
        handledReadyGeneration = nil
        // A swap to another copy keeps the viewer's play or pause, and holds the new item still
        // until it has sought to where the old one was. A swap during that wait keeps waiting to play.
        wantsAutoPlay = stream.continuesPlayback ? player.rate != 0 || wantsAutoPlay : true
        if stream.continuesPlayback {
            player.pause()
        }
        hasTornDown = false
        coordinator?.replaceTarget(stream.target)

        Self.prepareAudioSessionAsync()

        var assetOptions: [String: Any] = [:]
        if !stream.mimeType.isEmpty {
            assetOptions[AVURLAssetOverrideMIMETypeKey] = stream.mimeType
        }
        let asset = AVURLAsset(url: stream.url, options: assetOptions.isEmpty ? nil : assetOptions)
        PlaybackFailureLog.recordLoad(url: stream.url, mimeType: stream.mimeType)
        let item = AVPlayerItem(asset: asset)
        // Keep initial buffering responsive over remote connections and tunnels.
        item.preferredForwardBufferDuration = 5
        item.externalMetadata = makeExternalMetadata(
            title: stream.title,
            subtitle: stream.subtitle,
            artwork: nil
        )
        let sameTitle = loadedTitleKey == stream.titleKey
        loadedTitleKey = stream.titleKey
        subtitles.detach()
        observeItem(item, stream: stream, sameTitle: sameTitle)
        player.replaceCurrentItem(with: item)

        // Start buffering and playback immediately when starting from 0 so the player never
        // sits paused waiting for a second Play tap. Progress reporting remains gated on readyToPlay.
        if model.pendingSeekMs == 0 && !stream.continuesPlayback {
            player.play()
        }

        artworkTask?.cancel()
        if !stream.artworkURL.isEmpty {
            let generation = stream.generation
            artworkTask = Task { [weak self, weak item] in
                guard let data = await Self.loadArtwork(stream.artworkURL), !Task.isCancelled else { return }
                let normalized = await Task.detached(priority: .utility) {
                    Self.normalizeArtwork(data)
                }.value
                guard !Task.isCancelled,
                      let normalized,
                      let self,
                      self.loadedGeneration == generation,
                      let item else { return }
                item.externalMetadata = self.makeExternalMetadata(
                    title: stream.title,
                    subtitle: stream.subtitle,
                    artwork: normalized
                )
            }
        }
    }

    func syncCountdownTimer(active: Bool) {
        if !active {
            countdownTask?.cancel()
            countdownTask = nil
            return
        }
        guard countdownTask == nil else { return }
        countdownTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self else { return }
                if self.model.nextEpisodePrompt == nil {
                    self.countdownTask = nil
                    return
                }
                let advanced = await self.model.tickNextEpisodeCountdown()
                if advanced {
                    self.countdownTask = nil
                    return
                }
            }
        }
    }

    // Ensures playback starts after AVPlayerViewController finishes mounting if presentation
    // momentarily paused the player before the user ever tapped Pause.
    func ensureAutoPlayIfNeeded() {
        guard needsAutoPlayStart else {
            return
        }
        player.play()
    }

    func teardown() async {
        guard !hasTornDown else { return }
        hasTornDown = true
        wantsAutoPlay = false
        loadedGeneration = nil
        loadedTitleKey = nil
        handledReadyGeneration = nil
        countdownTask?.cancel()
        countdownTask = nil
        artworkTask?.cancel()
        artworkTask = nil
        subtitles.reset()
        audio.reset()

        // Stop playback and release media resources immediately before waiting on progress RPC.
        player.pause()
        player.replaceCurrentItem(with: nil)
        itemStatusObservation?.invalidate()
        itemStatusObservation = nil
        timeControlObservation?.invalidate()
        timeControlObservation = nil
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
            self.timeObserver = nil
        }
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
            self.endObserver = nil
        }
        if let failedToEndObserver {
            NotificationCenter.default.removeObserver(failedToEndObserver)
            self.failedToEndObserver = nil
        }

        await model.handleDismiss()
    }

    fileprivate func handleWillStartPictureInPicture() {
        isRestoringFromPiP = false
        coordinator?.didStartPictureInPicture()
    }

    fileprivate func handleRestoreFromPictureInPicture(completion: @escaping (Bool) -> Void) {
        isRestoringFromPiP = true
        coordinator?.requestRestoreFromPictureInPicture(completion: completion)
    }

    fileprivate func handleDidStopPictureInPicture() {
        let restored = isRestoringFromPiP
        isRestoringFromPiP = false
        if !restored {
            Task { @MainActor [weak self] in
                await self?.teardown()
                self?.coordinator?.didStopPictureInPicture(restoredUI: false)
            }
        } else {
            coordinator?.didStopPictureInPicture(restoredUI: true)
        }
    }

    private func installObservers() {
        timeControlObservation = Self.observeTimeControlStatus(player) { [weak self] oldStatus, newStatus in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if newStatus == .playing {
                    self.wantsAutoPlay = false
                }
                if oldStatus == .playing && newStatus == .paused {
                    await self.model.handlePause()
                }
            }
        }

        let interval = CMTime(seconds: 0.5, preferredTimescale: 600)
        timeObserver = Self.addPeriodicTimeObserver(player: player, interval: interval) { [weak self] time in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let positionMs = Self.milliseconds(from: time)
                let durationMs = Self.milliseconds(from: self.player.currentItem?.duration ?? .invalid)
                let isPlaying = self.player.timeControlStatus == .playing
                await self.model.handleTimeTick(
                    positionMs: positionMs,
                    durationMs: durationMs,
                    isPlaying: isPlaying
                )
                self.syncCountdownTimer(active: self.model.nextEpisodePrompt != nil)
            }
        }
    }

    private func observeItem(_ item: AVPlayerItem, stream: ActivePlaybackStream, sameTitle: Bool) {
        let generation = stream.generation
        itemStatusObservation?.invalidate()
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        if let failedToEndObserver {
            NotificationCenter.default.removeObserver(failedToEndObserver)
        }

        itemStatusObservation = Self.observeItemStatus(item) { [weak self] status, duration, isDecodeFailure in
            Task { @MainActor [weak self] in
                guard let self, self.loadedGeneration == generation, self.player.currentItem != nil else { return }
                switch status {
                case .readyToPlay:
                    guard self.handledReadyGeneration != generation else { return }
                    self.handledReadyGeneration = generation
                    guard let playingItem = self.player.currentItem else { return }
                    let audioLanguage = await self.audio.applyPreferred(to: playingItem, stream: stream)
                    guard self.loadedGeneration == generation, self.player.currentItem != nil else { return }
                    await self.subtitles.start(on: playingItem, audioLanguage: audioLanguage, sameTitle: sameTitle)
                    guard self.loadedGeneration == generation, self.player.currentItem != nil else { return }
                    let durationMs = Self.milliseconds(from: duration)
                    let seekMs = self.model.prepareInitialSeekOnReady(durationMs: durationMs)
                    if seekMs > 0 {
                        let targetTime = CMTime(value: Int64(seekMs), timescale: 1000)
                        // Keyframe-friendly tolerance avoids long stalls seeking into remote MP4s.
                        let tolerance = CMTime(seconds: 1, preferredTimescale: 600)
                        await self.player.seek(
                            to: targetTime,
                            toleranceBefore: tolerance,
                            toleranceAfter: tolerance
                        )
                        guard self.loadedGeneration == generation, self.player.currentItem != nil else { return }
                    }
                    let actualMs = Self.milliseconds(from: self.player.currentTime())
                    self.model.markReadyAfterSeek(positionMs: actualMs, durationMs: durationMs)
                    if self.wantsAutoPlay {
                        self.player.play()
                    }

                case .failed:
                    await self.model.handlePlaybackFailure(isUnsupportedDecode: isDecodeFailure)
                    self.applyCurrentStream()

                case .unknown:
                    break
                @unknown default:
                    break
                }
            }
        }

        endObserver = Self.addEndObserver(for: item) { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.loadedGeneration == generation else { return }
                await self.model.handleDidPlayToEndTime()
                self.syncCountdownTimer(active: self.model.nextEpisodePrompt != nil)
            }
        }

        failedToEndObserver = Self.addFailedToEndObserver(for: item) { [weak self] isDecodeFailure in
            Task { @MainActor [weak self] in
                guard let self, self.loadedGeneration == generation else { return }
                await self.model.handlePlaybackFailure(isUnsupportedDecode: isDecodeFailure)
                self.applyCurrentStream()
            }
        }
    }

    private func makeExternalMetadata(
        title: String,
        subtitle: String?,
        artwork: (data: Data, dataType: String)?
    ) -> [AVMetadataItem] {
        var items: [AVMetadataItem] = []

        let titleItem = AVMutableMetadataItem()
        titleItem.identifier = .commonIdentifierTitle
        titleItem.value = title as NSString
        titleItem.extendedLanguageTag = "und"
        items.append(titleItem)

        if let subtitle, !subtitle.isEmpty {
            let subtitleItem = AVMutableMetadataItem()
            subtitleItem.identifier = .commonIdentifierDescription
            subtitleItem.value = subtitle as NSString
            subtitleItem.extendedLanguageTag = "und"
            items.append(subtitleItem)
        }

        if let artwork {
            let artItem = AVMutableMetadataItem()
            artItem.identifier = .commonIdentifierArtwork
            artItem.value = artwork.data as NSData
            artItem.dataType = artwork.dataType
            items.append(artItem)
        }

        return items
    }

    // A download's poster is a file on the device; streamed art is a signed link.
    private static func loadArtwork(_ urlString: String) async -> Data? {
        if let url = URL(string: urlString), url.isFileURL {
            return await Task.detached(priority: .utility) { try? Data(contentsOf: url) }.value
        }
        return await SignedArtLoader.shared.loadData(for: urlString)
    }

    private nonisolated static func normalizeArtwork(_ data: Data) -> (data: Data, dataType: String)? {
        if data.starts(with: [0x89, 0x50, 0x4E, 0x47]) {
            return (data, kCMMetadataBaseDataType_PNG as String)
        }
        if data.starts(with: [0xFF, 0xD8, 0xFF]) {
            return (data, kCMMetadataBaseDataType_JPEG as String)
        }
        guard let image = UIImage(data: data), let jpeg = image.jpegData(compressionQuality: 0.85) else {
            return nil
        }
        return (jpeg, kCMMetadataBaseDataType_JPEG as String)
    }

    // KVO and notification closures are created in nonisolated helpers so Swift 6 never asserts
    // MainActor isolation when AVFoundation triggers callbacks on background media queues.

    private nonisolated static func observeTimeControlStatus(
        _ player: AVPlayer,
        onChange: @escaping @Sendable (AVPlayer.TimeControlStatus?, AVPlayer.TimeControlStatus) -> Void
    ) -> NSKeyValueObservation {
        player.observe(\.timeControlStatus, options: [.old, .new]) { observedPlayer, change in
            onChange(change.oldValue, observedPlayer.timeControlStatus)
        }
    }

    private nonisolated static func observeItemStatus(
        _ item: AVPlayerItem,
        onChange: @escaping @Sendable (AVPlayerItem.Status, CMTime, Bool) -> Void
    ) -> NSKeyValueObservation {
        item.observe(\.status, options: [.initial, .new]) { observedItem, _ in
            if observedItem.status == .failed {
                PlaybackFailureLog.record(item: observedItem, error: observedItem.error)
            }
            onChange(observedItem.status, observedItem.duration, isDecodeFailure(observedItem.error))
        }
    }

    private nonisolated static func addPeriodicTimeObserver(
        player: AVPlayer,
        interval: CMTime,
        onTick: @escaping @Sendable (CMTime) -> Void
    ) -> Any {
        player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { time in
            onTick(time)
        }
    }

    private nonisolated static func addEndObserver(
        for item: AVPlayerItem,
        onEnd: @escaping @Sendable () -> Void
    ) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { _ in
            onEnd()
        }
    }

    private nonisolated static func addFailedToEndObserver(
        for item: AVPlayerItem,
        onFailure: @escaping @Sendable (Bool) -> Void
    ) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: item,
            queue: .main
        ) { notification in
            let error = notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
            if let item = notification.object as? AVPlayerItem {
                PlaybackFailureLog.record(item: item, error: error)
            }
            onFailure(isDecodeFailure(error))
        }
    }

    private nonisolated static func milliseconds(from time: CMTime) -> UInt64 {
        guard time.isNumeric && time.isValid else { return 0 }
        let seconds = CMTimeGetSeconds(time)
        guard seconds.isFinite && seconds > 0 else { return 0 }
        return UInt64(seconds * 1000)
    }

    private nonisolated static func isDecodeFailure(_ error: Error?) -> Bool {
        guard let nsError = error as NSError?, nsError.domain == AVFoundationErrorDomain else {
            return false
        }
        let unsupportedCodes: Set<Int> = [
            AVError.Code.fileFormatNotRecognized.rawValue,
            AVError.Code.decoderNotFound.rawValue,
            AVError.Code.decoderTemporarilyUnavailable.rawValue,
            AVError.Code.contentIsNotAuthorized.rawValue,
            AVError.Code.noLongerPlayable.rawValue,
        ]
        return unsupportedCodes.contains(nsError.code)
    }
}

struct AVPlayerControllerRepresentable: UIViewControllerRepresentable {
    let host: AVPlayerHostController

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        if host.needsAutoPlayStart {
            DispatchQueue.main.async {
                host.ensureAutoPlayIfNeeded()
            }
        }
        return host.controller
    }

    func updateUIViewController(_ uiViewController: AVPlayerViewController, context: Context) {
        if host.needsAutoPlayStart {
            DispatchQueue.main.async {
                host.ensureAutoPlayIfNeeded()
            }
        }
    }
}
#endif
