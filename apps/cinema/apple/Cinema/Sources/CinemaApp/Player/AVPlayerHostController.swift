import AVFoundation
import AVKit
import CinemaCore
import Foundation
import SwiftUI

#if os(iOS)
import UIKit

// Owns the player, the view that draws it and the state the controls show. Everything the
// controls do to playback goes through its commands. CinemaPlayerCoordinator retains it so
// playback survives the player screen closing for Picture in Picture.
@MainActor
final class AVPlayerHostController {
    let model: CinemaPlayerSessionModel
    let player: AVPlayer
    let playerView = PlayerLayerView()
    let controls = PlayerControlsModel()
    // Lives here, not in the controls, so the brightness the viewer set carries over to the
    // next episode.
    let brightness = ScreenBrightnessSession()

    private weak var coordinator: CinemaPlayerCoordinator?
    private let audio = AudioTrackSelector()
    private let subtitles = SubtitleTrackSelector()
    private let pictureInPicture: PictureInPictureBridge
    private let nowPlaying: NowPlayingBridge
    private var loadedGeneration: Int?
    private var loadedTitleKey: String?
    private var handledReadyGeneration: Int?
    // True while a new item waits to seek to its start position, which keeps it paused.
    private var isHoldingForSeek = false
    // The rate the host last gave the player. Any other rate was set from outside the host.
    private var hostRate: Float = 0
    // Counts seeks, so only the latest one ends the hold on the shown position.
    private var seekCount = 0
    // True once the title played to its end, until a seek or another stream.
    private var hasPlayedToEnd = false
    // True while the player sits paused by an interruption such as a phone call.
    private var isPausedByInterruption = false
    private var itemStatusObservation: NSKeyValueObservation?
    private var pictureSizeObservation: NSKeyValueObservation?
    private var timeControlObservation: NSKeyValueObservation?
    private var hasTornDown = false

    private nonisolated(unsafe) var timeObserver: Any?
    private nonisolated(unsafe) var endObserver: NSObjectProtocol?
    private nonisolated(unsafe) var failedToEndObserver: NSObjectProtocol?
    private nonisolated(unsafe) var rateObserver: NSObjectProtocol?
    private nonisolated(unsafe) var countdownTask: Task<Void, Never>?

    deinit {
        countdownTask?.cancel()
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
        }
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        if let failedToEndObserver {
            NotificationCenter.default.removeObserver(failedToEndObserver)
        }
        if let rateObserver {
            NotificationCenter.default.removeObserver(rateObserver)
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

        Self.prepareAudioSessionAsync()
        player.allowsExternalPlayback = true
        player.usesExternalPlaybackWhileExternalScreenIsActive = true

        playerView.playerLayer.player = player
        pictureInPicture = PictureInPictureBridge(playerLayer: playerView.playerLayer)
        nowPlaying = NowPlayingBridge(player: player)

        installObservers()
        followPictureInPicture()
        followNowPlaying()
        audio.onViewerSwitch = { [weak self] language in
            self?.subtitles.audioLanguageChanged(language)
        }
        followTracks()
        followStream()
    }

    // Applies the model's stream now and each time it changes. Nothing else hands a stream to
    // the player, so next episodes and reloads also arrive while the player screen is closed
    // for Picture in Picture.
    private func followStream() {
        guard !hasTornDown else { return }
        let stream = withObservationTracking {
            model.currentStream
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                self?.followStream()
            }
        }
        // An expired link is being replaced. The controls hold from here, before the new
        // stream arrives, so a skip or scrub is not spent on the stream that failed.
        if case .recovering = model.state, !controls.isLoadingStream {
            controls.streamWillLoad(
                continuesPlayback: true,
                startMs: model.lastKnownPositionMs,
                durationMs: model.lastKnownDurationMs
            )
            syncPlaybackState()
        }
        // The small window cannot show a failure, so it closes and the failure screen waits in
        // the full player for the viewer to come back.
        if case .failed = model.state, pictureInPicture.isActive {
            coordinator?.presentFullPlayer()
            pictureInPicture.stop()
        }
        if let stream {
            apply(stream)
        }
    }

    private func apply(_ stream: ActivePlaybackStream) {
        guard loadedGeneration != stream.generation else { return }
        loadedGeneration = stream.generation
        handledReadyGeneration = nil
        hasPlayedToEnd = false
        // An item that must first seek, to the resume point or to where the old stream was,
        // stays paused until it has.
        isHoldingForSeek = stream.continuesPlayback || model.pendingSeekMs > 0
        if isHoldingForSeek {
            hold()
        }
        controls.streamWillLoad(
            continuesPlayback: stream.continuesPlayback,
            startMs: model.pendingSeekMs,
            durationMs: model.lastKnownDurationMs
        )
        syncPlaybackState()
        coordinator?.replaceTarget(stream.target)

        Self.prepareAudioSessionAsync()

        var assetOptions: [String: Any] = [:]
        if !stream.mimeType.isEmpty {
            assetOptions[AVURLAssetOverrideMIMETypeKey] = stream.mimeType
        }
        let asset = AVURLAsset(url: stream.url, options: assetOptions.isEmpty ? nil : assetOptions)
        PlaybackFailureLog.recordLoad(url: stream.url, mimeType: stream.mimeType)
        let item = AVPlayerItem(asset: asset)
        let sameTitle = loadedTitleKey == stream.titleKey
        loadedTitleKey = stream.titleKey
        audio.reset()
        subtitles.detach()
        observeItem(item, stream: stream, sameTitle: sameTitle)
        player.replaceCurrentItem(with: item)
        nowPlaying.show(
            title: stream.title,
            subtitle: stream.subtitle,
            artworkURL: stream.artworkURL,
            on: item
        )

        // Start buffering and playback immediately when starting from 0 so the player never
        // sits paused waiting for a second Play tap. Progress reporting remains gated on readyToPlay.
        if !isHoldingForSeek {
            startIfWanted()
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

    // MARK: Commands

    // A title that played to its end starts over, as it did with the stock controls.
    func play() {
        model.viewerSetPlayback(true)
        if hasPlayedToEnd {
            performSeek(toMs: 0)
        }
        if !isHoldingForSeek {
            startIfWanted()
        }
        syncPlaybackState()
    }

    func pause() {
        model.viewerSetPlayback(false)
        hold()
        syncPlaybackState()
    }

    // Does nothing while a stream loads.
    func seek(toMs positionMs: UInt64) {
        guard let targetMs = controls.seekTarget(forMs: positionMs) else { return }
        performSeek(toMs: targetMs)
    }

    // Moves forward, or back for a negative amount. Does nothing while a stream loads.
    func skip(byMs deltaMs: Int64) {
        guard let targetMs = controls.skipTarget(byMs: deltaMs) else { return }
        performSeek(toMs: targetMs)
    }

    // The speed is kept as the player's default rate, which every play starts at, so it lasts
    // through pause, seek, reloads and the next episode until this host closes.
    func setSpeed(_ speed: Float) {
        player.defaultRate = speed
        controls.speedChanged(speed)
        if player.rate != 0 {
            hostRate = speed
            player.rate = speed
        }
    }

    func setVideoFit(_ fit: PlayerVideoFit) {
        playerView.playerLayer.videoGravity = fit == .fill ? .resizeAspectFill : .resizeAspect
        controls.videoFitChanged(fit)
    }

    func selectAudioTrack(_ index: Int) {
        audio.pick(index)
    }

    func selectSubtitles(_ selection: SubtitleSelection) {
        subtitles.pick(selection)
    }

    // Hands the Audio and Subtitles menus their rows, now and each time they change.
    private func followTracks() {
        audio.onChange = { [weak self] in
            guard let self else { return }
            self.controls.audioTracksChanged(names: self.audio.trackNames, checked: self.audio.selectedIndex)
        }
        subtitles.onChange = { [weak self] in
            guard let self else { return }
            self.controls.subtitleMenuChanged(self.subtitles.menu)
        }
    }

    // Does nothing when Picture in Picture is not possible. The full player closes once the
    // small window is up, and stays if it never comes up.
    func startPictureInPicture() {
        pictureInPicture.start()
    }

    // Closes the small window and keeps playing in the full player, which the caller presents.
    func returnFromPictureInPicture() {
        pictureInPicture.stop()
    }

    private func followPictureInPicture() {
        pictureInPicture.onStateChange = { [weak self] in
            guard let self else { return }
            self.controls.pictureInPictureChanged(
                isPossible: self.pictureInPicture.isPossible,
                isActive: self.pictureInPicture.isActive
            )
        }
        pictureInPicture.onStart = { [weak self] in
            guard let self, !self.hasTornDown else { return }
            self.coordinator?.didStartPictureInPicture()
        }
        pictureInPicture.onRestore = { [weak self] completion in
            guard let self, !self.hasTornDown, let coordinator = self.coordinator else {
                completion(false)
                return
            }
            coordinator.requestRestoreFromPictureInPicture(completion: completion)
        }
        pictureInPicture.onStop = { [weak self] in
            self?.pictureInPictureStopped()
        }
    }

    // A small window that went away with the full player back on screen was a return to it.
    // Any other way, the viewer closed the small window, which ends the title.
    private func pictureInPictureStopped() {
        guard !hasTornDown, let coordinator else { return }
        if coordinator.isFullScreenPresented {
            coordinator.didRestoreFromPictureInPicture()
        } else {
            close()
        }
    }

    // Commands from the lock screen, Control Centre and headphone buttons run the same host
    // commands as the controls on screen.
    private func followNowPlaying() {
        nowPlaying.onPlay = { [weak self] in self?.play() }
        nowPlaying.onPause = { [weak self] in self?.pause() }
        nowPlaying.onTogglePlayPause = { [weak self] in
            guard let self else { return }
            if self.controls.isPlaying {
                self.pause()
            } else {
                self.play()
            }
        }
        nowPlaying.onSkip = { [weak self] deltaMs in self?.skip(byMs: deltaMs) }
        nowPlaying.onSeek = { [weak self] positionMs in self?.seek(toMs: positionMs) }
        // Only a title the interruption itself paused plays on after it, and only when the
        // viewer has not paused since. One the system paused earlier, such as for a locked
        // phone, stays paused.
        nowPlaying.onInterruptionEnded = { [weak self] shouldResume in
            guard let self, !self.hasTornDown else { return }
            let wasPausedByInterruption = self.isPausedByInterruption
            self.isPausedByInterruption = false
            guard shouldResume, wasPausedByInterruption else { return }
            if !self.isHoldingForSeek {
                self.startIfWanted()
            }
            self.syncPlaybackState()
        }
        // Stays paused until the viewer plays, as when they pause.
        nowPlaying.onHeadphonesRemoved = { [weak self] in
            guard let self, !self.hasTornDown else { return }
            self.pause()
        }
    }

    private func performSeek(toMs targetMs: UInt64) {
        hasPlayedToEnd = false
        seekCount += 1
        let seek = seekCount
        let generation = loadedGeneration
        controls.seekStarted(toMs: targetMs)
        player.seek(
            to: CMTime(value: Int64(targetMs), timescale: 1000),
            toleranceBefore: .zero,
            toleranceAfter: .zero
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.seekCount == seek, self.loadedGeneration == generation else { return }
                self.controls.seekFinished(positionMs: Self.milliseconds(from: self.player.currentTime()))
            }
        }
    }

    private func hold() {
        hostRate = 0
        player.pause()
    }

    // Plays unless the viewer paused. Play starts at the speed the viewer picked, which the
    // player keeps as its default rate.
    private func startIfWanted() {
        guard model.wantsPlayback else { return }
        hostRate = player.defaultRate
        player.play()
    }

    // A rate the host did not set is a play or pause made outside it, taken as the viewer's.
    private func playerRateChanged(reason: AVPlayer.RateDidChangeReason?) {
        let rate = player.rate
        isPausedByInterruption = reason == .audioSessionInterrupted && rate == 0
        guard reason == .setRateCalled, !hasTornDown, rate != hostRate else { return }
        hostRate = rate
        model.viewerSetPlayback(rate != 0)
        if rate != 0, isHoldingForSeek {
            hold()
        }
        syncPlaybackState()
    }

    // Tells the controls whether the title plays. While a stream loads the player is held
    // paused, so the controls show what the viewer asked for instead.
    private func syncPlaybackState() {
        guard !hasTornDown else { return }
        if controls.isLoadingStream {
            controls.playbackChanged(isPlaying: model.wantsPlayback, isWaitingForData: model.wantsPlayback)
        } else {
            controls.playbackChanged(
                isPlaying: player.rate != 0,
                isWaitingForData: player.timeControlStatus == .waitingToPlayAtSpecifiedRate
            )
        }
    }

    // Stops the player and leaves the full-screen player at once, then saves progress. Runs
    // once, however many ways the player was closed.
    func close() {
        guard !hasTornDown else { return }
        hasTornDown = true
        isHoldingForSeek = false
        loadedGeneration = nil
        loadedTitleKey = nil
        handledReadyGeneration = nil
        countdownTask?.cancel()
        countdownTask = nil
        nowPlaying.clear()
        subtitles.reset()
        audio.reset()
        pictureInPicture.stop()

        // Stop playback and release media resources immediately before waiting on progress RPC.
        player.pause()
        player.replaceCurrentItem(with: nil)
        itemStatusObservation?.invalidate()
        itemStatusObservation = nil
        pictureSizeObservation?.invalidate()
        pictureSizeObservation = nil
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
        if let rateObserver {
            NotificationCenter.default.removeObserver(rateObserver)
            self.rateObserver = nil
        }

        coordinator?.playerClosed(self)
        Task { @MainActor [model, coordinator] in
            await model.handleDismiss()
            coordinator?.progressSaved()
        }
    }

    private func installObservers() {
        timeControlObservation = Self.observeTimeControlStatus(player) { [weak self] oldStatus, newStatus in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.syncPlaybackState()
                if oldStatus == .playing && newStatus == .paused {
                    await self.model.handlePause()
                }
            }
        }
        rateObserver = Self.addRateObserver(for: player) { [weak self] reason in
            self?.playerRateChanged(reason: reason)
        }

        let interval = CMTime(seconds: 0.5, preferredTimescale: 600)
        timeObserver = Self.addPeriodicTimeObserver(player: player, interval: interval) { [weak self] time in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let positionMs = Self.milliseconds(from: time)
                let durationMs = Self.milliseconds(from: self.player.currentItem?.duration ?? .invalid)
                let isPlaying = self.player.timeControlStatus == .playing
                self.controls.timeChanged(positionMs: positionMs, durationMs: durationMs)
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
                        // Keyframe-friendly tolerance avoids long stalls seeking into remote streams.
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
                    self.isHoldingForSeek = false
                    self.controls.streamReady(positionMs: actualMs, durationMs: durationMs)
                    self.startIfWanted()
                    self.syncPlaybackState()

                case .failed:
                    await self.model.handlePlaybackFailure(isUnsupportedDecode: isDecodeFailure)

                case .unknown:
                    break
                @unknown default:
                    break
                }
            }
        }

        // The picture size is unknown for a new item, and changes when Auto moves between
        // qualities, so the Quality menu's Auto row follows it.
        pictureSizeObservation?.invalidate()
        pictureSizeObservation = Self.observePictureSize(item) { [weak self] size in
            Task { @MainActor [weak self] in
                guard let self, self.loadedGeneration == generation else { return }
                self.controls.pictureSizeChanged(size)
            }
        }

        endObserver = Self.addEndObserver(for: item) { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.loadedGeneration == generation else { return }
                self.hasPlayedToEnd = true
                await self.model.handleDidPlayToEndTime()
                self.syncCountdownTimer(active: self.model.nextEpisodePrompt != nil)
            }
        }

        failedToEndObserver = Self.addFailedToEndObserver(for: item) { [weak self] isDecodeFailure in
            Task { @MainActor [weak self] in
                guard let self, self.loadedGeneration == generation else { return }
                await self.model.handlePlaybackFailure(isUnsupportedDecode: isDecodeFailure)
            }
        }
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

    private nonisolated static func observePictureSize(
        _ item: AVPlayerItem,
        onChange: @escaping @Sendable (CGSize) -> Void
    ) -> NSKeyValueObservation {
        item.observe(\.presentationSize, options: [.initial, .new]) { observedItem, _ in
            onChange(observedItem.presentationSize)
        }
    }

    // Reports each rate change with its reason: a play, pause or rate call, by the host or from
    // outside it, or a pause the system made, such as for a phone call.
    private nonisolated static func addRateObserver(
        for player: AVPlayer,
        onChange: @escaping @MainActor @Sendable (AVPlayer.RateDidChangeReason?) -> Void
    ) -> NSObjectProtocol {
        NotificationCenter.default.addObserver(
            forName: AVPlayer.rateDidChangeNotification,
            object: player,
            queue: .main
        ) { notification in
            // The main queue delivers this, and the reason key can only be read on the main actor.
            nonisolated(unsafe) let notification = notification
            MainActor.assumeIsolated {
                onChange(notification.userInfo?[AVPlayer.rateDidChangeReasonKey] as? AVPlayer.RateDidChangeReason)
            }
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
#endif
