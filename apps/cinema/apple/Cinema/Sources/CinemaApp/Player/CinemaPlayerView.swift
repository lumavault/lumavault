import AVKit
import CinemaCore
import LumaVaultSDK
import SwiftUI

public struct CinemaPlayerView: View {
    public let target: PlaybackTarget
    public let client: any CinemaLibraryClient
    public let coordinator: CinemaPlayerCoordinator
    public let onDismiss: () -> Void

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
        onDismiss: @escaping () -> Void
    ) {
        self.target = target
        self.client = client
        self.coordinator = coordinator
        self.onDismiss = onDismiss

        #if os(iOS)
        if let existing = coordinator.retainedPlaybackObject as? AVPlayerHostController,
           existing.model.target == target {
            _sessionModel = State(initialValue: existing.model)
            _host = State(initialValue: existing)
        } else {
            let previous = coordinator.retainedPlaybackObject as? AVPlayerHostController
            coordinator.retainedPlaybackObject = nil
            let model = CinemaPlayerSessionModel(target: target, client: client)
            _sessionModel = State(initialValue: model)
            _host = State(initialValue: nil)
            if let previous {
                Task { @MainActor in
                    await previous.teardown()
                }
            }
        }
        #elseif os(tvOS)
        let model = CinemaPlayerSessionModel(target: target, client: client)
        let created = TVPlayerHostController(model: model, coordinator: coordinator)
        coordinator.retainedPlaybackObject = created
        _sessionModel = State(initialValue: model)
        _tvHost = State(initialValue: created)
        #else
        _sessionModel = State(initialValue: CinemaPlayerSessionModel(target: target, client: client))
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
        }
        .preferredColorScheme(.dark)
        #if os(iOS)
        .statusBarHidden(true)
        #endif
        .onAppear {
            coordinator.completePendingPictureInPictureRestoreIfNeeded()
        }
        .onDisappear {
            // When dismissed by Apple's built-in close button or swipe down (not Picture-in-Picture),
            // flush progress and tear down the player cleanly.
            if !coordinator.isPictureInPictureActive {
                Task {
                    #if os(iOS)
                    await host?.teardown()
                    #elseif os(tvOS)
                    await tvHost?.teardown()
                    #else
                    await sessionModel.handleDismiss()
                    #endif
                    onDismiss()
                }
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
                // Let the fullScreenCover start animating before instantiating AVPlayerViewController,
                // hiding controller creation inside the getPlayback network round-trip.
                await Task.yield()
                _ = ensureHost()
                #endif
                await loadTask
            }

            #if os(iOS)
            if let stream = sessionModel.currentStream {
                ensureHost().applyStreamIfNeeded(stream)
            }
            #elseif os(tvOS)
            if let stream = sessionModel.currentStream {
                tvHost?.applyStreamIfNeeded(stream)
            }
            #endif
        }
        .onChange(of: sessionModel.currentStream) { _, stream in
            #if os(iOS)
            if let stream {
                ensureHost().applyStreamIfNeeded(stream)
            }
            #elseif os(tvOS)
            if let stream {
                tvHost?.applyStreamIfNeeded(stream)
            }
            #endif
        }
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

    @ViewBuilder
    private func activePlayerLayer(stream: ActivePlaybackStream, recovering: Bool) -> some View {
        ZStack {
            #if os(iOS)
            if let host {
                AVPlayerControllerRepresentable(host: host)
                    .ignoresSafeArea()
            }
            #elseif os(tvOS)
            if let tvHost {
                TVPlayerControllerRepresentable(controller: tvHost.controller)
                    .ignoresSafeArea()
            }
            #else
            VideoPlayer(player: AVPlayer(url: stream.url))
                .ignoresSafeArea()
            #endif

            if recovering {
                ProgressView("Refreshing stream...")
                    .padding(16)
                    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .allowsHitTesting(false)
            }
        }
        .overlay(alignment: .top) {
            if let upgradedAt = sessionModel.qualityUpgradedAt {
                Label("Quality upgraded", systemImage: "sparkles")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(CinemaTheme.foreground)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(.top, 24)
                    .allowsHitTesting(false)
                    .transition(.opacity)
                    .task(id: upgradedAt) {
                        try? await Task.sleep(for: .seconds(CinemaPlayerSessionModel.qualityNoticeSeconds))
                        guard !Task.isCancelled else { return }
                        withAnimation { sessionModel.dismissQualityNotice() }
                    }
            }
        }
        #if os(iOS)
        .overlay(alignment: .topTrailing) {
            if let host {
                SubtitleMenuButton(subtitles: host.subtitles)
            }
        }
        #endif
        // Rely on AVPlayerViewController's native close button instead of duplicating one.
        // Only the Next Episode prompt sits above the player, strictly within its own bounds.
        .overlay(alignment: .bottomTrailing) {
            if let prompt = sessionModel.nextEpisodePrompt {
                NextEpisodeOverlayCard(
                    episode: prompt.episode,
                    secondsRemaining: prompt.secondsRemaining,
                    onPlayNow: {
                        Task { await sessionModel.playNextEpisode() }
                    },
                    onDismiss: {
                        sessionModel.dismissNextEpisodePrompt()
                    }
                )
                #if os(tvOS)
                .padding(.trailing, 60)
                .padding(.bottom, 60)
                #else
                .padding(.trailing, 20)
                .padding(.bottom, 72)
                #endif
            }
        }
    }

    private var loadingOverlay: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            ProgressView()
                .tint(CinemaTheme.accent)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            #if !os(tvOS)
            Button(action: closePlayer) {
                Image(systemName: "xmark")
                    .font(.headline.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .background(Color.black.opacity(0.55), in: Circle())
            }
            .padding(.top, 16)
            .padding(.leading, 16)
            .accessibilityLabel("Close player")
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
        Task {
            #if os(iOS)
            await host?.teardown()
            #elseif os(tvOS)
            await tvHost?.teardown()
            #else
            await sessionModel.handleDismiss()
            #endif
            onDismiss()
        }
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

#if os(iOS)
// Captions button for the library's subtitle tracks, which AVKit's own menu cannot list on iOS.
private struct SubtitleMenuButton: View {
    let subtitles: SubtitleOverlayController

    var body: some View {
        if !subtitles.tracks.isEmpty && subtitles.isButtonVisible {
            Menu {
                Picker("Subtitles", selection: selection) {
                    Text("Off").tag(String?.none)
                    ForEach(subtitles.tracks) { track in
                        Text(track.displayName).tag(Optional(track.id))
                    }
                }
            } label: {
                Image(systemName: subtitles.activeTrackID == nil ? "captions.bubble" : "captions.bubble.fill")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(Color.black.opacity(0.45), in: Circle())
            }
            .simultaneousGesture(TapGesture().onEnded { subtitles.showButton() })
            .accessibilityLabel("Subtitles")
            .padding(.top, 64)
            .padding(.trailing, 16)
            .transition(.opacity)
        }
    }

    private var selection: Binding<String?> {
        Binding(
            get: { subtitles.activeTrackID },
            set: { id in
                subtitles.select(subtitles.tracks.first { $0.id == id })
            }
        )
    }
}
#endif

private struct NextEpisodeOverlayCard: View {
    let episode: Lumavault_Cinema_V1_Episode
    let secondsRemaining: Int
    let onPlayNow: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Next Episode in \(secondsRemaining)s")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(CinemaTheme.accent)
                Spacer()
                #if !os(tvOS)
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(CinemaTheme.mutedForeground)
                        .frame(width: 24, height: 24)
                }
                .accessibilityLabel("Dismiss next episode")
                #endif
            }

            HStack(spacing: 12) {
                SignedArtView(
                    urlString: episode.stillURL,
                    title: CinemaFormatting.episodeCode(
                        season: episode.seasonNumber,
                        episode: episode.episodeNumber
                    ),
                    aspectRatio: 16 / 9
                )
                .frame(width: 96, height: 54)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

                VStack(alignment: .leading, spacing: 3) {
                    Text(CinemaFormatting.episodeCode(season: episode.seasonNumber, episode: episode.episodeNumber))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(CinemaTheme.mutedForeground)
                    Text(episode.title.isEmpty ? "Episode \(episode.episodeNumber)" : episode.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(CinemaTheme.foreground)
                        .lineLimit(2)
                }
            }

            #if os(tvOS)
            HStack(spacing: 16) {
                Button(action: onPlayNow) {
                    Label("Play Next", systemImage: "play.fill")
                }
                .cinemaPrimaryButton()

                Button("Dismiss", action: onDismiss)
                    .cinemaSecondaryButton()
            }
            #else
            Button(action: onPlayNow) {
                Label("Play Next", systemImage: "play.fill")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(CinemaPrimaryButtonStyle())
            #endif
        }
        #if os(tvOS)
        .padding(24)
        .frame(maxWidth: 460)
        #else
        .padding(14)
        .frame(maxWidth: 310)
        #endif
        .background(CinemaTheme.card.opacity(0.95), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(CinemaTheme.border, lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.45), radius: 16, y: 6)
    }
}
