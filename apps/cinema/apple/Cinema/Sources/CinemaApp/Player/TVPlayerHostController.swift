#if os(tvOS)
import AVFoundation
import AVKit
import CinemaCore
import Foundation
import SwiftUI
import UIKit

// Owns AVPlayer and native AVPlayerViewController on Apple TV, connecting AVFoundation
// playback lifecycle events to CinemaPlayerSessionModel for resume seek, progress sync,
// expired stream recovery, Info panel metadata, and Next Episode auto-advance.
@MainActor
final class TVPlayerHostController {
    let model: CinemaPlayerSessionModel
    let player: AVPlayer
    let controller: AVPlayerViewController

    private let audio = AudioTrackSelector()
    private let subtitles = SubtitleTrackSelector()
    private weak var coordinator: CinemaPlayerCoordinator?
    private var loadedGeneration: Int?
    private var loadedTitleKey: String?
    private var playsWhenReady = true
    private var isTornDown = false
    private var itemStatusObservation: NSKeyValueObservation?
    private var pictureSizeObservation: NSKeyValueObservation?
    private var shownAutoLabel = ""
    private var timeControlObservation: NSKeyValueObservation?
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

    init(model: CinemaPlayerSessionModel, coordinator: CinemaPlayerCoordinator) {
        self.model = model
        self.coordinator = coordinator
        self.player = AVPlayer()
        self.controller = AVPlayerViewController()

        configureAudioSession()
        controller.player = player
        installPlayerObservers()
        audio.onViewerSwitch = { [weak self] language in
            self?.subtitles.audioLanguageChanged(language)
        }
    }

    func applyStreamIfNeeded(_ stream: ActivePlaybackStream) {
        guard !isTornDown, loadedGeneration != stream.generation else { return }
        loadedGeneration = stream.generation
        // A swap to another copy keeps the viewer's play or pause, and holds the new item still
        // until it has sought to where the old one was. A swap during that wait keeps waiting to play.
        playsWhenReady = stream.continuesPlayback ? player.rate != 0 || playsWhenReady : true
        if stream.continuesPlayback {
            player.pause()
        }
        coordinator?.replaceTarget(stream.target)

        // The stream URL has no file extension, so tell AVPlayer the type the server reported.
        var assetOptions: [String: Any] = [:]
        if !stream.mimeType.isEmpty {
            assetOptions[AVURLAssetOverrideMIMETypeKey] = stream.mimeType
        }
        let asset = AVURLAsset(url: stream.url, options: assetOptions.isEmpty ? nil : assetOptions)
        PlaybackFailureLog.recordLoad(url: stream.url, mimeType: stream.mimeType)
        let item = AVPlayerItem(asset: asset)
        item.externalMetadata = Self.makeExternalMetadata(
            title: stream.title,
            subtitle: stream.subtitle,
            artworkData: nil
        )
        let sameTitle = loadedTitleKey == stream.titleKey
        loadedTitleKey = stream.titleKey
        subtitles.detach()
        observeItem(item, stream: stream, sameTitle: sameTitle)
        player.replaceCurrentItem(with: item)
        showQualityMenu(for: stream)

        artworkTask?.cancel()
        if !stream.artworkURL.isEmpty {
            let generation = stream.generation
            artworkTask = Task { [weak self, weak item] in
                guard let data = await SignedArtLoader.shared.loadData(for: stream.artworkURL),
                      !Task.isCancelled,
                      let self,
                      self.loadedGeneration == generation,
                      let item else { return }
                item.externalMetadata = Self.makeExternalMetadata(
                    title: stream.title,
                    subtitle: stream.subtitle,
                    artworkData: data
                )
            }
        }
    }

    // Auto and the title's own qualities, beside the system's audio and subtitle menus.
    private func showQualityMenu(for stream: ActivePlaybackStream) {
        guard !stream.qualities.isEmpty else {
            controller.transportBarCustomMenuItems = []
            return
        }
        let checked = model.qualityCap.cap.effective(among: stream.qualities)
        shownAutoLabel = currentAutoLabel
        let actions = ([.auto] + stream.qualities).map { cap in
            UIAction(title: cap == .auto ? shownAutoLabel : cap.label, state: cap == checked ? .on : .off) { [weak self] _ in
                // The checked row may stand for a higher saved choice, which picking it keeps.
                guard let self, cap != checked else { return }
                self.model.qualityCap.cap = cap
                self.showQualityMenu(for: stream)
                Task { await self.model.reloadForQualityCap() }
            }
        }
        controller.transportBarCustomMenuItems = [
            UIMenu(
                title: "Quality",
                image: UIImage(systemName: "slider.horizontal.3"),
                options: .singleSelection,
                children: actions
            ),
        ]
    }

    private var currentAutoLabel: String {
        QualityCap.autoLabel(
            choice: model.qualityCap.cap,
            pictureSize: player.currentItem?.presentationSize ?? .zero
        )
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

    func teardown() async {
        guard !isTornDown else { return }
        isTornDown = true
        loadedGeneration = nil
        countdownTask?.cancel()
        countdownTask = nil
        artworkTask?.cancel()
        artworkTask = nil

        await model.handleDismiss()

        subtitles.reset()
        audio.reset()
        loadedTitleKey = nil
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
    }

    private func configureAudioSession() {
        let audioSession = AVAudioSession.sharedInstance()
        try? audioSession.setCategory(.playback, mode: .moviePlayback, options: [])
        try? audioSession.setActive(true)
    }

    private func installPlayerObservers() {
        timeControlObservation = Self.observeTimeControlStatus(player) { [weak self] oldStatus, newStatus in
            Task { @MainActor [weak self] in
                guard let self, !self.isTornDown else { return }
                if oldStatus == .playing && newStatus == .paused {
                    await self.model.handlePause()
                }
            }
        }

        let interval = CMTime(seconds: 0.5, preferredTimescale: 600)
        timeObserver = Self.addPeriodicTimeObserver(player: player, interval: interval) { [weak self] time in
            Task { @MainActor [weak self] in
                guard let self, !self.isTornDown else { return }
                let positionMs = Self.milliseconds(from: time)
                let durationMs = Self.milliseconds(from: self.player.currentItem?.duration ?? .invalid)
                let playing = self.player.timeControlStatus == .playing
                await self.model.handleTimeTick(
                    positionMs: positionMs,
                    durationMs: durationMs,
                    isPlaying: playing
                )
                self.syncCountdownTimer(active: self.model.nextEpisodePrompt != nil)
            }
        }
    }

    private func observeItem(_ item: AVPlayerItem, stream: ActivePlaybackStream, sameTitle: Bool) {
        let generation = stream.generation
        itemStatusObservation?.invalidate()
        pictureSizeObservation?.invalidate()
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        if let failedToEndObserver {
            NotificationCenter.default.removeObserver(failedToEndObserver)
        }

        itemStatusObservation = Self.observeItemStatus(item) { [weak self] status, duration, isDecodeFailure in
            Task { @MainActor [weak self] in
                guard let self, !self.isTornDown, self.loadedGeneration == generation, self.player.currentItem != nil else {
                    return
                }
                switch status {
                case .readyToPlay:
                    guard let playingItem = self.player.currentItem else { return }
                    let audioLanguage = await self.audio.applyPreferred(to: playingItem, stream: stream)
                    guard !self.isTornDown, self.loadedGeneration == generation, self.player.currentItem != nil else {
                        return
                    }
                    await self.subtitles.start(on: playingItem, audioLanguage: audioLanguage, sameTitle: sameTitle)
                    guard !self.isTornDown, self.loadedGeneration == generation, self.player.currentItem != nil else {
                        return
                    }
                    let durationMs = Self.milliseconds(from: duration)
                    let seekMs = self.model.prepareInitialSeekOnReady(durationMs: durationMs)
                    if seekMs > 0 {
                        let targetTime = CMTime(value: Int64(seekMs), timescale: 1000)
                        await self.player.seek(to: targetTime, toleranceBefore: .zero, toleranceAfter: .zero)
                        guard !self.isTornDown, self.loadedGeneration == generation, self.player.currentItem != nil else {
                            return
                        }
                    }
                    let actualMs = Self.milliseconds(from: self.player.currentTime())
                    self.model.markReadyAfterSeek(positionMs: actualMs, durationMs: durationMs)
                    if self.playsWhenReady {
                        self.playsWhenReady = false
                        self.player.play()
                    }

                case .failed:
                    await self.model.handlePlaybackFailure(isUnsupportedDecode: isDecodeFailure)

                case .unknown:
                    break
                @unknown default:
                    break
                }
            }
        }

        // Auto switches between copies of different sizes mid-film.
        pictureSizeObservation = Self.observePictureSize(item) { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, !self.isTornDown, self.loadedGeneration == generation,
                      self.currentAutoLabel != self.shownAutoLabel else { return }
                self.showQualityMenu(for: stream)
            }
        }

        endObserver = Self.addEndObserver(for: item) { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, !self.isTornDown, self.loadedGeneration == generation else { return }
                await self.model.handleDidPlayToEndTime()
                self.syncCountdownTimer(active: self.model.nextEpisodePrompt != nil)
            }
        }

        failedToEndObserver = Self.addFailedToEndObserver(for: item) { [weak self] isDecodeFailure in
            Task { @MainActor [weak self] in
                guard let self, !self.isTornDown, self.loadedGeneration == generation else { return }
                await self.model.handlePlaybackFailure(isUnsupportedDecode: isDecodeFailure)
            }
        }
    }

    private static func makeExternalMetadata(
        title: String,
        subtitle: String?,
        artworkData: Data?
    ) -> [AVMetadataItem] {
        var items: [AVMetadataItem] = []

        if !title.isEmpty {
            let item = AVMutableMetadataItem()
            item.identifier = .commonIdentifierTitle
            item.value = title as NSString
            item.extendedLanguageTag = "und"
            items.append(item)
        }

        if let subtitle, !subtitle.isEmpty {
            let item = AVMutableMetadataItem()
            item.identifier = .commonIdentifierDescription
            item.value = subtitle as NSString
            item.extendedLanguageTag = "und"
            items.append(item)
        }

        if let artworkData, !artworkData.isEmpty {
            let item = AVMutableMetadataItem()
            item.identifier = .commonIdentifierArtwork
            item.value = artworkData as NSData
            item.dataType = kCMMetadataBaseDataType_RawData as String
            items.append(item)
        }

        return items
    }

    // All KVO and notification closures live in nonisolated helpers so Swift 6 never injects
    // MainActor executor assertions onto AVFoundation background callbacks.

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
        item.observe(\.status, options: [.new]) { observedItem, _ in
            if observedItem.status == .failed {
                PlaybackFailureLog.record(item: observedItem, error: observedItem.error)
            }
            onChange(observedItem.status, observedItem.duration, isDecodeFailure(observedItem.error))
        }
    }

    private nonisolated static func observePictureSize(
        _ item: AVPlayerItem,
        onChange: @escaping @Sendable () -> Void
    ) -> NSKeyValueObservation {
        item.observe(\.presentationSize, options: []) { _, _ in onChange() }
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

struct TVPlayerControllerRepresentable: UIViewControllerRepresentable {
    let controller: AVPlayerViewController

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        controller
    }

    func updateUIViewController(_ uiViewController: AVPlayerViewController, context: Context) {}
}
#endif
