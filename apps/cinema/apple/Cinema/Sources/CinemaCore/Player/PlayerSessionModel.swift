import Connect
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Observation

public enum PlayerFailureKind: Equatable, Sendable {
    case noPlayableSource(Lumavault_Cinema_V1_NoPlayableSourceReason)
    case unsupportedFormat
    case network(String)
}

public struct ActivePlaybackStream: Equatable, Sendable {
    public internal(set) var generation: Int
    public let target: PlaybackTarget
    public let url: URL
    public let mimeType: String
    public let expiresAt: Date?
    public let title: String
    public let subtitle: String?
    public let artworkURL: String
    public let nextEpisode: Lumavault_Cinema_V1_Episode?
    public let audioTracks: [Lumavault_Cinema_V1_AudioTrack]
    // ISO 639-1 code of the title's original language, empty when unknown.
    public let originalLanguage: String
    // The movie or series a viewer's audio pick is remembered for.
    public let titleKey: String
    // The stored file the sources point at, compared with GetPlaybackFile to spot a better copy.
    public let mediaFileID: String
    // The qualities of this title that this device plays, highest first.
    public internal(set) var qualities: [QualityCap] = []
    // Set when this stream replaces one that was already playing the same title, so the player
    // keeps the viewer's play or pause state instead of starting playback itself.
    public internal(set) var continuesPlayback = false
    // A finished download played from the device. Its link never expires and its file is never
    // checked against the server's.
    public internal(set) var isLocal = false

    public func isExpired(now: Date) -> Bool {
        guard let expiresAt else {
            return true
        }
        return expiresAt <= now
    }
}

// A finished download as the player needs it, with the device's own resume position.
public struct LocalPlaybackItem: Equatable, Sendable {
    public let assetURL: URL
    public let title: String
    public let subtitle: String?
    // A file URL for the saved poster, or empty.
    public let artworkURL: String
    public let audioTracks: [Lumavault_Cinema_V1_AudioTrack]
    public let originalLanguage: String
    public let titleKey: String
    public let devicePositionMs: UInt64

    public init(
        assetURL: URL,
        title: String,
        subtitle: String?,
        artworkURL: String,
        audioTracks: [Lumavault_Cinema_V1_AudioTrack],
        originalLanguage: String,
        titleKey: String,
        devicePositionMs: UInt64
    ) {
        self.assetURL = assetURL
        self.title = title
        self.subtitle = subtitle
        self.artworkURL = artworkURL
        self.audioTracks = audioTracks
        self.originalLanguage = originalLanguage
        self.titleKey = titleKey
        self.devicePositionMs = devicePositionMs
    }
}

// The person's downloads, as the player sees them. Apple TV has none.
@MainActor
public protocol LocalPlaybackSource: AnyObject {
    // How long a download waits online for GetPlayback before it plays from the device position.
    var serverTimeout: Duration { get }
    // The finished download of this title, or nil to stream it.
    func item(for target: PlaybackTarget) -> LocalPlaybackItem?
    // The episode Up Next offers when the server can't say: the next downloaded one.
    func nextDownloadedEpisode(after target: PlaybackTarget) -> Lumavault_Cinema_V1_Episode?
    func savePosition(target: PlaybackTarget, positionMs: UInt64, durationMs: UInt64)
    // Keeps a report the server could not take, to send later with when it was watched.
    func queueProgress(target: PlaybackTarget, positionMs: UInt64, durationMs: UInt64, watchedAt: Date)
    // Sends this title's queued reports within timeout. Returns false when one is still queued.
    func sendQueuedProgress(
        for target: PlaybackTarget,
        client: any CinemaLibraryClient,
        within timeout: Duration
    ) async -> Bool
}

// How the player names a title, the same for streams and downloads.
public enum PlaybackLabel {
    public static func movieKey(_ id: String) -> String {
        "movie:\(id)"
    }

    public static func seriesKey(_ id: String) -> String {
        "series:\(id)"
    }

    public static func episodeSubtitle(season: UInt32, episode: UInt32, title: String) -> String {
        let code = CinemaFormatting.episodeCode(season: season, episode: episode)
        return title.isEmpty ? code : "\(code) • \(title)"
    }
}

public struct NextEpisodePromptState: Equatable, Sendable {
    public let episode: Lumavault_Cinema_V1_Episode
    public var secondsRemaining: Int
}

public enum PlaybackSessionState: Equatable, Sendable {
    case loading
    case ready(ActivePlaybackStream)
    case recovering(ActivePlaybackStream)
    case failed(PlayerFailureKind)
}

@Observable
@MainActor
public final class CinemaPlayerSessionModel {
    public static let progressReportIntervalMs: UInt64 = 10_000
    public static let nextEpisodePromptWindowMs: UInt64 = 30_000
    public static let nextEpisodeCountdownSeconds = 10
    // While playing, how often the player asks whether the title's stored file changed.
    public static let fileCheckIntervalSeconds: TimeInterval = 60
    // How long the quality notice stays up after switching to a better copy.
    public static let qualityNoticeSeconds: TimeInterval = 5
    // How far a better copy must play before the old file is let go as its fallback.
    public static let swapSettleMs: UInt64 = 3_000

    public private(set) var target: PlaybackTarget
    public private(set) var state: PlaybackSessionState = .loading
    public private(set) var nextEpisodePrompt: NextEpisodePromptState?
    public private(set) var isItemReady = false
    public private(set) var pendingSeekMs: UInt64 = 0
    public private(set) var lastKnownPositionMs: UInt64 = 0
    public private(set) var lastKnownDurationMs: UInt64 = 0
    // Set when the player moved to a better copy of the title, cleared after the notice shows.
    public private(set) var qualityUpgradedAt: Date?
    // Whether the viewer wants the title playing. A stream that replaces the current one starts
    // in this state, so a play or pause made while it loads is kept.
    public private(set) var wantsPlayback = true

    public let qualityCap: QualityCapSetting

    private let client: any CinemaLibraryClient
    private let localSource: (any LocalPlaybackSource)?
    // False while the app shows the offline Downloads view, when no server method is called.
    private let isOnline: @MainActor () -> Bool
    private let capabilitiesProvider: @Sendable () -> Lumavault_Cinema_V1_PlaybackCapabilities
    private let clock: @Sendable () -> Date
    private var streamGeneration = 0
    private var hasRefreshedCurrentExpiry = false
    private var lastPeriodicReportAt: Date?
    private var dismissedNextPrompt = false
    private var lastReportedKey: (PlaybackTarget, UInt64, UInt64)?
    private var reportInFlight: Task<Void, Never>?
    private var lastFileCheckAt: Date?
    private var isCheckingFile = false
    // Whether the latest time tick saw the player playing, so a pause stops a pending swap.
    private var isPlaybackActive = false
    // The stream a swap replaced, restored if the new one fails before it plays. A swap is to a
    // better copy of the title, or to another quality the viewer picked.
    private var swapFallback: (generation: Int, previous: ActivePlaybackStream, isBetterCopy: Bool)?
    // A better copy that would not play, so the check stops swapping to it every minute.
    private var rejectedFileID: String?
    // True while the first title plays from its start instead of the saved resume point.
    private var startsFromBeginning: Bool
    // True from a start from the beginning until playback moves, so closing the player first
    // leaves the saved resume point as it was.
    private var keepsSavedProgress: Bool
    @ObservationIgnored private var offlineUpNext: (generation: Int, episode: Lumavault_Cinema_V1_Episode?)?

    public init(
        target: PlaybackTarget,
        client: any CinemaLibraryClient,
        localSource: (any LocalPlaybackSource)? = nil,
        isOnline: @escaping @MainActor () -> Bool = { true },
        startFromBeginning: Bool = false,
        qualityCap: QualityCapSetting = .shared,
        capabilitiesProvider: @escaping @Sendable () -> Lumavault_Cinema_V1_PlaybackCapabilities = {
            ApplePlaybackCapabilities.current()
        },
        clock: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.target = target
        self.client = client
        self.localSource = localSource
        self.isOnline = isOnline
        self.startsFromBeginning = startFromBeginning
        self.keepsSavedProgress = startFromBeginning
        self.qualityCap = qualityCap
        self.capabilitiesProvider = capabilitiesProvider
        self.clock = clock
    }

    public var currentStream: ActivePlaybackStream? {
        switch state {
        case .ready(let stream), .recovering(let stream):
            return stream
        case .loading, .failed:
            return nil
        }
    }

    public func load() async {
        isItemReady = false
        nextEpisodePrompt = nil
        dismissedNextPrompt = false
        hasRefreshedCurrentExpiry = false
        lastPeriodicReportAt = nil
        lastFileCheckAt = nil
        state = .loading

        await fetchPlayback(start: initialStart)
    }

    public func retry() async {
        let resumeMs = lastKnownPositionMs
        isItemReady = false
        state = .loading
        await fetchPlayback(start: resumeMs > 0 ? .at(resumeMs) : initialStart)
    }

    private var initialStart: StartPosition {
        startsFromBeginning ? .at(0) : .resume
    }

    // Called once AVPlayerItem reaches .readyToPlay. Returns the seek target in milliseconds
    // to apply before playback reports any progress.
    public func prepareInitialSeekOnReady(durationMs: UInt64) -> UInt64 {
        if durationMs > 0 {
            lastKnownDurationMs = durationMs
        }
        return pendingSeekMs
    }

    // Marks the player ready only after the initial or recovery seek has completed so an unready
    // load can never overwrite saved progress with zero.
    public func markReadyAfterSeek(positionMs: UInt64, durationMs: UInt64) {
        isItemReady = true
        hasRefreshedCurrentExpiry = false
        lastKnownPositionMs = positionMs
        if durationMs > 0 {
            lastKnownDurationMs = durationMs
        }
        lastPeriodicReportAt = clock()
    }

    // Captures live playback time, manages the Next Episode prompt, and sends periodic progress
    // every 10 seconds while playing.
    public func handleTimeTick(positionMs: UInt64, durationMs: UInt64, isPlaying: Bool) async {
        isPlaybackActive = isPlaying
        guard isItemReady else { return }

        lastKnownPositionMs = positionMs
        if positionMs > 0 {
            keepsSavedProgress = false
        }
        if durationMs > 0 {
            lastKnownDurationMs = durationMs
        }

        if isPlaying,
           let swapFallback,
           currentStream?.generation == swapFallback.generation,
           positionMs >= pendingSeekMs + Self.swapSettleMs {
            self.swapFallback = nil
            if swapFallback.isBetterCopy {
                qualityUpgradedAt = clock()
            }
        }

        updateNextEpisodePromptVisibility(positionMs: positionMs, durationMs: lastKnownDurationMs)

        guard isPlaying else { return }
        let now = clock()
        let elapsedMs: UInt64
        if let last = lastPeriodicReportAt {
            elapsedMs = UInt64(max(0, now.timeIntervalSince(last) * 1000))
        } else {
            elapsedMs = Self.progressReportIntervalMs
        }

        if elapsedMs >= Self.progressReportIntervalMs {
            lastPeriodicReportAt = now
            await flushProgress()
        }

        await checkForNewFileIfDue(now: now)
    }

    public func dismissQualityNotice() {
        qualityUpgradedAt = nil
    }

    // The viewer played or paused, at any time, including while a stream loads.
    public func viewerSetPlayback(_ playing: Bool) {
        wantsPlayback = playing
    }

    // Asks once a minute of playing time whether a better copy replaced the stored file, and
    // moves to it at the current position when one did. A failed check keeps the current stream.
    private func checkForNewFileIfDue(now: Date) async {
        guard !isCheckingFile, let stream = currentStream, !stream.isLocal else { return }
        guard let last = lastFileCheckAt else {
            lastFileCheckAt = now
            return
        }
        guard now.timeIntervalSince(last) >= Self.fileCheckIntervalSeconds else { return }
        lastFileCheckAt = now
        isCheckingFile = true
        defer { isCheckingFile = false }

        guard let fileID = try? await client.getPlaybackFile(target: stream.target),
              !fileID.isEmpty,
              fileID != stream.mediaFileID,
              fileID != rejectedFileID else {
            return
        }
        // The old file keeps playing and reporting while the new link is fetched, and the swap
        // is dropped if the viewer paused or something else replaced the stream meanwhile.
        let stillPlaying = {
            self.isPlaybackActive && self.isItemReady && self.currentStream?.generation == stream.generation
        }
        guard stillPlaying() else { return }
        await flushProgress()
        if await fetchPlayback(start: .current, keepingCurrentOnFailure: true, commitIf: stillPlaying),
           let generation = currentStream?.generation {
            swapFallback = (generation, stream, true)
        }
    }

    // Moves to a new link for the quality the viewer picked, at the current position. When it
    // can't be fetched or won't play, the current stream carries on. A download has no other
    // quality, and a load under way already uses the new choice.
    public func reloadForQualityCap() async {
        guard case .ready(let stream) = state, !stream.isLocal else { return }
        if await fetchPlayback(start: .current, keepingCurrentOnFailure: true),
           let generation = currentStream?.generation {
            // A stream that was itself still a swap has not proven it plays, so keep its fallback.
            if let unproven = swapFallback, unproven.generation == stream.generation {
                swapFallback = (generation, unproven.previous, unproven.isBetterCopy)
            } else {
                swapFallback = (generation, stream, false)
            }
        }
    }

    // True while the title playing has an episode after it that can play now.
    public var hasNextEpisode: Bool {
        upNextEpisode != nil
    }

    public func tickNextEpisodeCountdown() async -> Bool {
        guard var prompt = nextEpisodePrompt else { return false }
        if prompt.secondsRemaining <= 1 {
            await playNextEpisode()
            return true
        }
        prompt.secondsRemaining -= 1
        nextEpisodePrompt = prompt
        return false
    }

    public func dismissNextEpisodePrompt() {
        dismissedNextPrompt = true
        nextEpisodePrompt = nil
    }

    public func handlePause() async {
        await flushProgress()
    }

    public func handleEnterBackground() async {
        await flushProgress()
    }

    public func handleDidPlayToEndTime() async {
        if isItemReady && lastKnownDurationMs > 0 {
            lastKnownPositionMs = lastKnownDurationMs
        }
        await flushProgress()
        if let next = upNextEpisode, !dismissedNextPrompt {
            nextEpisodePrompt = NextEpisodePromptState(episode: next, secondsRemaining: 1)
        }
    }

    public func handleDismiss() async {
        await flushProgress()
    }

    // Handles both AVPlayerItem.status == .failed and AVPlayerItemFailedToPlayToEndTime.
    // Refreshes the stream URL once per expiry while preserving the current playback position.
    public func handlePlaybackFailure(isUnsupportedDecode: Bool) async {
        if let swapFallback, currentStream?.generation == swapFallback.generation {
            // The new stream would not play, so go back to the one that did. An expired old
            // link cannot be replayed, so that case fails like any other.
            self.swapFallback = nil
            if swapFallback.isBetterCopy {
                rejectedFileID = currentStream?.mediaFileID
            }
            if !swapFallback.previous.isExpired(now: clock()) {
                isItemReady = false
                pendingSeekMs = lastKnownPositionMs
                streamGeneration += 1
                var previous = swapFallback.previous
                previous.generation = streamGeneration
                previous.continuesPlayback = true
                state = .ready(previous)
                return
            }
        }
        if let stream = currentStream,
           !stream.isLocal,
           !hasRefreshedCurrentExpiry,
           stream.isExpired(now: clock()) {
            hasRefreshedCurrentExpiry = true
            isItemReady = false
            let preservedPosition = lastKnownPositionMs > 0 ? lastKnownPositionMs : pendingSeekMs
            state = .recovering(stream)
            await fetchPlayback(start: .at(preservedPosition))
            return
        }

        isItemReady = false
        if isUnsupportedDecode {
            state = .failed(.unsupportedFormat)
        } else {
            state = .failed(.network("Something went wrong playing this title."))
        }
    }

    // Flushes final progress for the ending episode before resetting the ready guard and switching
    // to next_episode so the previous episode's timestamp can never be reported against the next one.
    public func playNextEpisode() async {
        guard let next = upNextEpisode else { return }

        await flushProgress()

        isItemReady = false
        nextEpisodePrompt = nil
        dismissedNextPrompt = false
        hasRefreshedCurrentExpiry = false
        pendingSeekMs = 0
        lastKnownPositionMs = 0
        lastKnownDurationMs = 0
        lastPeriodicReportAt = nil
        lastFileCheckAt = nil
        startsFromBeginning = false
        keepsSavedProgress = false
        target = .episode(id: next.id)
        state = .loading

        await fetchPlayback(start: .resume)
    }

    public func flushProgress() async {
        guard isItemReady, lastKnownDurationMs > 0, !keepsSavedProgress else { return }

        let reportTarget = target
        let position = min(lastKnownPositionMs, lastKnownDurationMs)
        let duration = lastKnownDurationMs

        let isLocal = currentStream?.isLocal == true
        let watchedAt = clock()
        if isLocal {
            localSource?.savePosition(target: reportTarget, positionMs: position, durationMs: duration)
        }
        guard isOnline() else {
            if isLocal {
                localSource?.queueProgress(
                    target: reportTarget,
                    positionMs: position,
                    durationMs: duration,
                    watchedAt: watchedAt
                )
            }
            return
        }

        if let last = lastReportedKey,
           last.0 == reportTarget,
           last.1 == position,
           last.2 == duration {
            // The same report may still be on its way. Closing waits for it, so the screens
            // behind the player reload only once it has landed.
            await reportInFlight?.value
            return
        }
        lastReportedKey = (reportTarget, position, duration)

        let report = Task {
            await sendReport(
                target: reportTarget,
                positionMs: position,
                durationMs: duration,
                watchedAt: watchedAt,
                isLocal: isLocal
            )
        }
        reportInFlight = report
        await report.value
    }

    private func sendReport(
        target reportTarget: PlaybackTarget,
        positionMs position: UInt64,
        durationMs duration: UInt64,
        watchedAt: Date,
        isLocal: Bool
    ) async {
        // Live reports carry no watched-at time, so a device clock running slow never drops them.
        do {
            _ = try await client.reportProgress(
                target: reportTarget,
                positionMs: position,
                durationMs: duration,
                watchedAt: nil
            )
        } catch where isLocal && Self.isNetworkFailure(error) {
            // The server dropped out before the app counted it as offline: keep the report.
            localSource?.queueProgress(
                target: reportTarget,
                positionMs: position,
                durationMs: duration,
                watchedAt: watchedAt
            )
        } catch {
            // Streams report again within seconds, so a failed one is not worth keeping.
        }
    }

    // Connect reports some lost connections, such as a failed DNS lookup, as unknown, with the
    // URL error kept beside it.
    private static func isNetworkFailure(_ error: Error) -> Bool {
        if let error = error as? ConnectError {
            return error.code == .unavailable || error.code == .deadlineExceeded || error.exception is URLError
        }
        return error is URLError
    }

    private enum StartPosition {
        // The server's saved resume position.
        case resume
        case at(UInt64)
        // Wherever the current stream has reached when the new one arrives.
        case current
    }

    // Returns whether a new stream is now playing. When keepingCurrentOnFailure is set, a
    // failed fetch leaves the current stream alone instead of showing an error. A response
    // that arrives after the target changed or another stream replaced this one is dropped.
    @discardableResult
    private func fetchPlayback(
        start: StartPosition,
        keepingCurrentOnFailure: Bool = false,
        commitIf shouldCommit: () -> Bool = { true }
    ) async -> Bool {
        let activeTarget = target
        let startGeneration = streamGeneration
        // A title that starts, starts over or recovers plays by itself. A stream that carries
        // on from the current one keeps the viewer's play or pause.
        if case .current = start {} else {
            wantsPlayback = true
        }
        // A swap to a better copy is about the server's files, so it never moves to a download.
        if !keepingCurrentOnFailure, let item = localSource?.item(for: activeTarget) {
            return await playLocal(item, start: start, target: activeTarget, generation: startGeneration)
        }
        guard isOnline() else {
            if !keepingCurrentOnFailure {
                state = .failed(.network("Only finished downloads play offline."))
            }
            return false
        }
        do {
            var cap: QualityCap
            var response: Lumavault_Cinema_V1_GetPlaybackResponse
            // The viewer may pick another quality while a request is out, so ask again for it.
            repeat {
                cap = qualityCap.cap
                response = try await client.getPlayback(target: activeTarget, capabilities: capabilities())
            } while cap != qualityCap.cap && target == activeTarget && streamGeneration == startGeneration
            guard target == activeTarget, streamGeneration == startGeneration, shouldCommit() else {
                return false
            }
            guard let source = response.sources.first,
                  let url = URL(string: source.url) else {
                if !keepingCurrentOnFailure {
                    state = .failed(.noPlayableSource(.unspecified))
                }
                return false
            }

            let startMs: UInt64
            switch start {
            case .resume: startMs = response.resumePositionMs
            case .at(let position): startMs = position
            case .current: startMs = lastKnownPositionMs
            }
            isItemReady = false
            pendingSeekMs = startMs
            lastKnownPositionMs = startMs
            lastKnownDurationMs = response.durationMs
            streamGeneration += 1

            let metadata = Self.extractMetadata(from: response)
            var stream = ActivePlaybackStream(
                generation: streamGeneration,
                target: activeTarget,
                url: url,
                mimeType: source.mimeType,
                expiresAt: source.hasExpiresAt ? source.expiresAt.date : nil,
                title: metadata.title,
                subtitle: metadata.subtitle,
                artworkURL: metadata.artworkURL,
                nextEpisode: response.hasNextEpisode ? response.nextEpisode : nil,
                audioTracks: response.audioTracks,
                originalLanguage: response.originalLanguage,
                titleKey: Self.titleKey(of: response),
                mediaFileID: response.mediaFileID
            )
            stream.qualities = response.qualityTiers.compactMap(QualityCap.init(tier:))
            if case .current = start {
                stream.continuesPlayback = true
            }
            state = .ready(stream)
            return true
        } catch {
            if !keepingCurrentOnFailure, target == activeTarget, streamGeneration == startGeneration {
                state = .failed(Self.failure(for: error))
            }
            return false
        }
    }

    private func capabilities() -> Lumavault_Cinema_V1_PlaybackCapabilities {
        var capabilities = capabilitiesProvider()
        capabilities.maxQuality = qualityCap.cap.tier
        return capabilities
    }

    // Plays a finished download from the device. Online, GetPlayback gives the resume position,
    // which follows the latest watched progress, and Up Next. Offline, or when it fails, the
    // device's own position and next downloaded episode are used.
    private func playLocal(
        _ item: LocalPlaybackItem,
        start: StartPosition,
        target activeTarget: PlaybackTarget,
        generation startGeneration: Int
    ) async -> Bool {
        var resumeMs = item.devicePositionMs
        var response: Lumavault_Cinema_V1_GetPlaybackResponse?
        if isOnline(), let localSource {
            // Progress queued for this title goes first, so the server's position includes it.
            // Both calls share the one timeout.
            let deadline = ContinuousClock.now + localSource.serverTimeout
            let allSent = await localSource.sendQueuedProgress(
                for: activeTarget,
                client: client,
                within: localSource.serverTimeout
            )
            guard target == activeTarget, streamGeneration == startGeneration else { return false }
            response = await playback(for: activeTarget, within: max(deadline - ContinuousClock.now, .zero))
            guard target == activeTarget, streamGeneration == startGeneration else { return false }
            // While this title's report is still queued, the server's position is older than the
            // device's.
            if let response, allSent {
                resumeMs = response.resumePositionMs
            }
        }
        let nextEpisode: Lumavault_Cinema_V1_Episode?
        if let response {
            nextEpisode = response.hasNextEpisode ? response.nextEpisode : nil
        } else {
            nextEpisode = localSource?.nextDownloadedEpisode(after: activeTarget)
        }

        let startMs: UInt64
        switch start {
        case .resume: startMs = resumeMs
        case .at(let position): startMs = position
        case .current: startMs = lastKnownPositionMs
        }
        isItemReady = false
        pendingSeekMs = startMs
        lastKnownPositionMs = startMs
        lastKnownDurationMs = 0
        streamGeneration += 1

        var stream = ActivePlaybackStream(
            generation: streamGeneration,
            target: activeTarget,
            url: item.assetURL,
            mimeType: "",
            expiresAt: nil,
            title: item.title,
            subtitle: item.subtitle,
            artworkURL: item.artworkURL,
            nextEpisode: nextEpisode,
            audioTracks: item.audioTracks,
            originalLanguage: item.originalLanguage,
            titleKey: item.titleKey,
            mediaFileID: ""
        )
        stream.isLocal = true
        state = .ready(stream)
        return true
    }

    // Waits at most timeout for GetPlayback, so a server that can't be reached never holds up a
    // download. A late answer is dropped.
    private func playback(
        for target: PlaybackTarget,
        within timeout: Duration
    ) async -> Lumavault_Cinema_V1_GetPlaybackResponse? {
        let client = client
        let capabilities = capabilities()
        return await withCheckedContinuation { continuation in
            let race = FirstAnswer(continuation)
            let fetch = Task {
                race.answer(try? await client.getPlayback(target: target, capabilities: capabilities))
            }
            Task {
                try? await Task.sleep(for: timeout)
                fetch.cancel()
                race.answer(nil)
            }
        }
    }

    // Offline, Up Next offers only downloaded episodes, even for a download that started online.
    // The lookup reads the disk, so it runs once per stream rather than on every time tick.
    private var upNextEpisode: Lumavault_Cinema_V1_Episode? {
        guard let stream = currentStream else { return nil }
        guard stream.isLocal, !isOnline() else { return stream.nextEpisode }
        if let cached = offlineUpNext, cached.generation == stream.generation {
            return cached.episode
        }
        let next = localSource?.nextDownloadedEpisode(after: stream.target)
        offlineUpNext = (stream.generation, next)
        return next
    }

    private static func failure(for error: Error) -> PlayerFailureKind {
        if let error = error as? ConnectError, let reason = noPlayableSourceReason(error) {
            return .noPlayableSource(reason)
        }
        return .network(UserFacingError.message(for: error, fallback: "Could not start playback."))
    }

    private func updateNextEpisodePromptVisibility(positionMs: UInt64, durationMs: UInt64) {
        guard !dismissedNextPrompt, durationMs > 0 else { return }
        guard let next = upNextEpisode else {
            nextEpisodePrompt = nil
            return
        }
        let remainingMs = durationMs > positionMs ? (durationMs - positionMs) : 0
        if remainingMs <= Self.nextEpisodePromptWindowMs {
            if nextEpisodePrompt?.episode.id != next.id {
                nextEpisodePrompt = NextEpisodePromptState(
                    episode: next,
                    secondsRemaining: Self.nextEpisodeCountdownSeconds
                )
            }
        } else if nextEpisodePrompt != nil {
            nextEpisodePrompt = nil
        }
    }

    // Why the server has nothing to play, or nil when the error is something else.
    private static func noPlayableSourceReason(_ error: ConnectError) -> Lumavault_Cinema_V1_NoPlayableSourceReason? {
        guard error.code == .failedPrecondition else { return nil }
        let details: [Lumavault_Cinema_V1_NoPlayableSourceError] = error.unpackedDetails()
        if let detail = details.first {
            return detail.reason
        }
        return error.message?.localizedCaseInsensitiveContains("playable") == true ? .unspecified : nil
    }

    private static func titleKey(of response: Lumavault_Cinema_V1_GetPlaybackResponse) -> String {
        if response.hasMovie {
            return PlaybackLabel.movieKey(response.movie.id)
        }
        if response.hasSeries {
            return PlaybackLabel.seriesKey(response.series.id)
        }
        return ""
    }

    private static func extractMetadata(
        from response: Lumavault_Cinema_V1_GetPlaybackResponse
    ) -> (title: String, subtitle: String?, artworkURL: String) {
        if response.hasMovie {
            let art = response.movie.posterURL.isEmpty ? response.movie.backdropURL : response.movie.posterURL
            return (response.movie.title, nil, art)
        }
        if response.hasSeries && response.hasEpisode {
            let detail = PlaybackLabel.episodeSubtitle(
                season: response.episode.seasonNumber,
                episode: response.episode.episodeNumber,
                title: response.episode.title
            )
            let art = [response.episode.stillURL, response.series.posterURL, response.series.backdropURL]
                .first { !$0.isEmpty } ?? ""
            return (response.series.title, detail, art)
        }
        return ("Cinema", nil, "")
    }
}

// Hands the first answer of a race to a waiting continuation and drops the rest.
@MainActor
final class FirstAnswer<Value: Sendable> {
    private var continuation: CheckedContinuation<Value, Never>?

    init(_ continuation: CheckedContinuation<Value, Never>) {
        self.continuation = continuation
    }

    func answer(_ value: Value) {
        continuation?.resume(returning: value)
        continuation = nil
    }
}
