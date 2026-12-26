import AVKit
import CinemaCore
import LumaVaultSDK
import SwiftUI

public struct CinemaPlayerView: View {
    public let target: PlaybackTarget
    public let client: any CinemaLibraryClient
    public let coordinator: CinemaPlayerCoordinator
    public let onDismiss: () -> Void
    private let localSource: (any LocalPlaybackSource)?
    private let isOnline: @MainActor () -> Bool

    @State private var sessionModel: CinemaPlayerSessionModel
    #if os(iOS)
    @State private var host: AVPlayerHostController?
    #elseif os(tvOS)
    @State private var tvHost: TVPlayerHostController?
    #endif
    @Environment(\.scenePhase) private var scenePhase

    public init(
        target: PlaybackTarget,
        client: any CinemaLibraryClient,
        coordinator: CinemaPlayerCoordinator,
        localSource: (any LocalPlaybackSource)? = nil,
        isOnline: @escaping @MainActor () -> Bool = { true },
        startFromBeginning: Bool = false,
        onDismiss: @escaping () -> Void
    ) {
        self.target = target
        self.client = client
        self.coordinator = coordinator
        self.localSource = localSource
        self.isOnline = isOnline
        self.onDismiss = onDismiss

        #if os(iOS)
        // A retained host is always the title to show: starting another title drops it first.
        // Its model moves to the next episode before the target given here does, so the two
        // are not compared.
        if let existing = coordinator.retainedPlaybackObject as? AVPlayerHostController {
            _sessionModel = State(initialValue: existing.model)
            _host = State(initialValue: existing)
        } else {
            let model = CinemaPlayerSessionModel(
                target: target,
                client: client,
                localSource: localSource,
                isOnline: isOnline,
                startFromBeginning: startFromBeginning
            )
            _sessionModel = State(initialValue: model)
            _host = State(initialValue: nil)
        }
        #elseif os(tvOS)
        let model = CinemaPlayerSessionModel(
            target: target,
            client: client,
            startFromBeginning: startFromBeginning
        )
        let created = TVPlayerHostController(model: model, coordinator: coordinator)
        coordinator.retainedPlaybackObject = created
        _sessionModel = State(initialValue: model)
        _tvHost = State(initialValue: created)
        #else
        _sessionModel = State(initialValue: CinemaPlayerSessionModel(
            target: target,
            client: client,
            startFromBeginning: startFromBeginning
        ))
        #endif
    }

    public var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            switch sessionModel.state {
            case .loading:
                loadingOverlay

            case .ready(let stream), .recovering(let stream):
                activePlayerLayer(stream: stream, recovering: isRecovering)

            case .failed(let failure):
                failureOverlay(failure)
            }

            #if os(iOS)
            // Over everything, the loading screen between episodes included, so a locked
            // screen takes no touch. A failed title stays open to touches so it can be closed.
            if let controls = host?.controls, isLocked, !isFailed {
                PlayerLockLayer(controls: controls)
            }
            #endif
        }
        .preferredColorScheme(.dark)
        #if os(iOS)
        .statusBarHidden(true)
        #endif
        .onAppear {
            coordinator.playerScreenAppeared()
        }
        .onDisappear {
            coordinator.playerScreenDisappeared()
            #if os(iOS)
            // The screen goes back to the brightness it had before the slider changed it.
            host?.brightness.restore()
            #endif
            // However the player screen went away, other than for Picture in Picture, flush
            // progress and tear down the player cleanly.
            if !coordinator.isPictureInPictureActive {
                #if os(iOS)
                closePlayer()
                #else
                Task {
                    #if os(tvOS)
                    await tvHost?.teardown()
                    #else
                    await sessionModel.handleDismiss()
                    #endif
                    onDismiss()
                }
                #endif
            }
        }
        #if os(tvOS)
        .onExitCommand {
            closePlayer()
        }
        #endif
        .task {
            #if os(iOS)
            // Configure the audio session off the main thread in parallel with getPlayback so
            // presenting the player cover never stalls the tap animation.
            AVPlayerHostController.prepareAudioSessionAsync()
            #endif

            let shouldLoad: Bool
            if case .loading = sessionModel.state {
                shouldLoad = true
            } else {
                shouldLoad = false
            }

            if shouldLoad {
                async let loadTask: Void = sessionModel.load()
                #if os(iOS)
                // Let the fullScreenCover start animating before creating the player, hiding its
                // creation inside the getPlayback network round-trip.
                await Task.yield()
                _ = ensureHost()
                #endif
                await loadTask
            }

            // On iPhone and iPad the host follows the model's stream itself.
            #if os(tvOS)
            if let stream = sessionModel.currentStream {
                tvHost?.applyStreamIfNeeded(stream)
            }
            #endif
        }
        #if os(tvOS)
        .onChange(of: sessionModel.currentStream) { _, stream in
            if let stream {
                tvHost?.applyStreamIfNeeded(stream)
            }
        }
        #endif
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                Task { await sessionModel.handleEnterBackground() }
            }
        }
    }

    private var isRecovering: Bool {
        if case .recovering = sessionModel.state {
            return true
        }
        return false
    }

    private var isLocked: Bool {
        #if os(iOS)
        host?.controls.isLocked ?? false
        #else
        false
        #endif
    }

    private var isFailed: Bool {
        if case .failed = sessionModel.state {
            return true
        }
        return false
    }

    @ViewBuilder
    private func activePlayerLayer(stream: ActivePlaybackStream, recovering: Bool) -> some View {
        #if os(iOS)
        // The overlay places the notices and the next episode card around its controls.
        if let host {
            PlayerLayerRepresentable(host: host)
                .ignoresSafeArea()
            PlayerControlsOverlay(
                host: host,
                session: sessionModel,
                isRecovering: recovering,
                onClose: closePlayer
            )
        }
        #else
        ZStack {
            #if os(tvOS)
            if let tvHost {
                TVPlayerControllerRepresentable(controller: tvHost.controller)
                    .ignoresSafeArea()
            }
            #else
            VideoPlayer(player: AVPlayer(url: stream.url))
                .ignoresSafeArea()
            #endif

            if recovering {
                RefreshingStreamNotice()
            }
        }
        .overlay(alignment: .top) {
            QualityUpgradedNotice(session: sessionModel)
                .padding(.top, 24)
        }
        .overlay(alignment: .bottomTrailing) {
            NextEpisodeNotice(session: sessionModel)
                #if os(tvOS)
                .padding(.trailing, 60)
                .padding(.bottom, 60)
                #else
                .padding(.trailing, 20)
                .padding(.bottom, 72)
                #endif
        }
        #endif
    }

    private var loadingOverlay: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            ProgressView()
                .tint(CinemaTheme.accent)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            #if !os(tvOS)
            // A locked player shows no Close button while the next episode loads.
            if !isLocked {
                PlayerCloseButton(action: closePlayer)
                    .padding(.top, 16)
                    .padding(.leading, 16)
            }
            #endif
        }
    }

    private func failureOverlay(_ failure: PlayerFailureKind) -> some View {
        VStack(spacing: 16) {
            Image(systemName: failureIcon(failure))
                .font(.system(size: 42))
                .foregroundStyle(CinemaTheme.accent)

            Text(failureTitle(failure))
                .font(.title3.weight(.bold))
                .foregroundStyle(CinemaTheme.foreground)
                .multilineTextAlignment(.center)

            if let subtitle = failureSubtitle(failure) {
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(CinemaTheme.mutedForeground)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 340)
            }

            HStack(spacing: 16) {
                if case .network = failure {
                    Button("Try again") {
                        Task { await sessionModel.retry() }
                    }
                    .cinemaPrimaryButton()
                }

                Button("Close", action: closePlayer)
                    .cinemaSecondaryButton()
            }
            .padding(.top, 4)
        }
        .padding(24)
    }

    #if os(iOS)
    private func ensureHost() -> AVPlayerHostController {
        if let host {
            return host
        }
        let created = AVPlayerHostController(model: sessionModel, coordinator: coordinator)
        coordinator.retainedPlaybackObject = created
        host = created
        return created
    }
    #endif

    private func closePlayer() {
        #if os(iOS)
        ensureHost().close()
        #else
        Task {
            #if os(tvOS)
            await tvHost?.teardown()
            #else
            await sessionModel.handleDismiss()
            #endif
            onDismiss()
        }
        #endif
    }

    private func failureIcon(_ failure: PlayerFailureKind) -> String {
        switch failure {
        case .noPlayableSource(.noAudio):
            return "speaker.slash"
        case .noPlayableSource:
            return "film"
        case .unsupportedFormat:
            return "exclamationmark.triangle"
        case .network:
            return "wifi.exclamationmark"
        }
    }

    private func failureTitle(_ failure: PlayerFailureKind) -> String {
        switch failure {
        case .noPlayableSource(.notConverted):
            return "This title is still being prepared."
        case .noPlayableSource(.noAudio):
            return "This copy has no sound and can't be played."
        case .noPlayableSource:
            return "This title is not available to play yet."
        case .unsupportedFormat:
            return "This device cannot play this video format."
        case .network:
            return "Something went wrong playing this title."
        }
    }

    private func failureSubtitle(_ failure: PlayerFailureKind) -> String? {
        switch failure {
        case .noPlayableSource:
            return nil
        case .unsupportedFormat:
            return "The video or audio codec in this file is not supported by AVPlayer on this device."
        case .network(let message):
            return message
        }
    }
}

#if !os(tvOS)
// The round Close button, shown while a title loads and in the iPhone and iPad controls.
struct PlayerCloseButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.headline.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 40, height: 40)
                .background(Color.black.opacity(0.55), in: Circle())
        }
        .accessibilityLabel("Close player")
    }
}
#endif
