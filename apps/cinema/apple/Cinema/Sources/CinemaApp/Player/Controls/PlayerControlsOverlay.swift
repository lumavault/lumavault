#if os(iOS)
import AVFoundation
import CinemaCore
import SwiftUI

// The iPhone and iPad player controls, drawn over the picture, with the notices and the next
// episode card placed clear of them.
struct PlayerControlsOverlay: View {
    let host: AVPlayerHostController
    let session: CinemaPlayerSessionModel
    let isRecovering: Bool
    let onClose: () -> Void

    @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
    @Environment(\.accessibilitySwitchControlEnabled) private var isSwitchControlOn
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @FocusState private var hasKeyboardFocus: Bool
    @State private var lastTapAt: Date?

    // Two taps on the picture this close together are a double tap.
    private static let doubleTapWindow: TimeInterval = 0.3
    // How far down a drag on the picture must go to close the player.
    private static let closeSwipeDistance: CGFloat = 120
    // The room the top bar and the bottom controls take, which the notices and the card keep
    // out of while the controls show.
    private static let topBarClearance: CGFloat = 64
    private static let bottomControlsClearance: CGFloat = 76
    // How far the centre buttons move aside for the next episode card on a phone on its side.
    private static let centreShiftForCard: CGFloat = 120

    private var controls: PlayerControlsModel {
        host.controls
    }

    // A narrow iPad window gets the phone layout.
    private var isWide: Bool {
        horizontalSizeClass == .regular
    }

    // The bottom controls cover the picture only where it reaches the bottom of the screen,
    // which is a phone on its side.
    private var liftsCaptions: Bool {
        controls.isVisible && verticalSizeClass == .compact
    }

    // On a phone on its side the next episode card reaches the middle of the screen.
    private var cardCrowdsCentre: Bool {
        verticalSizeClass == .compact && session.nextEpisodePrompt != nil
    }

    var body: some View {
        ZStack {
            gestureLayer

            if controls.isVisible {
                scrim
                    .transition(.opacity)
            }

            if isRecovering {
                RefreshingStreamNotice()
            } else if controls.isVisible {
                // The notice takes the centre while a stream refreshes.
                PlayerCenterControls(host: host, isWide: isWide)
                    .offset(x: cardCrowdsCentre ? -Self.centreShiftForCard : 0)
                    .transition(.opacity)
            }

            if controls.isVisible {
                VStack(spacing: 0) {
                    PlayerTopBar(
                        host: host,
                        title: session.currentStream?.title ?? "",
                        subtitle: session.currentStream?.subtitle,
                        onClose: onClose
                    )
                    Spacer(minLength: 0)
                    PlayerScrubber(host: host)
                    PlayerMenuRow()
                }
                .padding(.horizontal, isWide ? 28 : 16)
                .padding(.top, 12)
                .padding(.bottom, 8)
                .transition(.opacity)
            }
        }
        .overlay(alignment: .top) {
            QualityUpgradedNotice(session: session)
                .padding(.top, controls.isVisible ? Self.topBarClearance : 24)
        }
        .overlay(alignment: .bottomTrailing) {
            NextEpisodeNotice(session: session)
                .padding(.trailing, 20)
                .padding(.bottom, controls.isVisible ? Self.bottomControlsClearance : 24)
        }
        .animation(.easeInOut(duration: 0.2), value: controls.isVisible)
        .animation(.easeInOut(duration: 0.2), value: cardCrowdsCentre)
        .persistentSystemOverlays(controls.isVisible ? .automatic : .hidden)
        .focusable()
        .focused($hasKeyboardFocus)
        .focusEffectDisabled()
        .onKeyPress(phases: .down) { press in
            handleKey(press.key)
        }
        .onContinuousHover { phase in
            if case .active = phase {
                controls.noteActivity()
            }
        }
        .accessibilityAction(.escape, onClose)
        .accessibilityAction(.magicTap, togglePlayback)
        .onAppear {
            hasKeyboardFocus = true
        }
        .task(id: controls.activityID) {
            let activityID = controls.activityID
            try? await Task.sleep(for: PlayerControlsConstants.hideDelay)
            guard !Task.isCancelled else { return }
            controls.quietDelayElapsed(for: activityID)
        }
        .onChange(of: isVoiceOverOn || isSwitchControlOn, initial: true) { _, isOn in
            controls.setAssistiveTechnologyOn(isOn)
        }
        .onChange(of: liftsCaptions, initial: true) { _, _ in
            applyCaptionLift()
        }
        .onChange(of: controls.isLoadingStream) { _, _ in
            // A new stream is a new player item, which starts with no rule.
            applyCaptionLift()
        }
    }

    // Takes the touches that land on the picture: a tap shows or hides the controls, a double
    // tap or a pinch switches between fit and fill, and a swipe down closes the player.
    private var gestureLayer: some View {
        Color.clear
            .contentShape(Rectangle())
            .ignoresSafeArea()
            .onTapGesture {
                handleTap()
            }
            .gesture(
                DragGesture(minimumDistance: 30)
                    .onEnded { value in
                        let down = value.translation.height
                        if down > Self.closeSwipeDistance, down > abs(value.translation.width) * 2 {
                            onClose()
                        }
                    }
            )
            .simultaneousGesture(
                MagnifyGesture()
                    .onEnded { value in
                        host.setVideoFit(value.magnification > 1 ? .fill : .fit)
                    }
            )
            .accessibilityHidden(true)
    }

    // Darkens the top and bottom of the picture so the controls read on a bright scene.
    private var scrim: some View {
        VStack(spacing: 0) {
            LinearGradient(colors: [.black.opacity(0.6), .clear], startPoint: .top, endPoint: .bottom)
                .frame(height: 120)
            Spacer(minLength: 0)
            LinearGradient(colors: [.clear, .black.opacity(0.6)], startPoint: .top, endPoint: .bottom)
                .frame(height: 140)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }

    // A tap acts at once, without waiting to see whether a second follows. The second tap of
    // a double tap switches between fit and fill and leaves the controls showing.
    private func handleTap() {
        let now = Date()
        if let lastTapAt, now.timeIntervalSince(lastTapAt) < Self.doubleTapWindow {
            self.lastTapAt = nil
            host.setVideoFit(controls.videoFit == .fit ? .fill : .fit)
            controls.noteActivity()
        } else {
            lastTapAt = now
            controls.toggleVisibility()
        }
    }

    private func togglePlayback() {
        if controls.isPlaying {
            host.pause()
        } else {
            host.play()
        }
    }

    // Any key shows the controls. Space, the arrows and Escape also act.
    private func handleKey(_ key: KeyEquivalent) -> KeyPress.Result {
        controls.noteActivity()
        switch key {
        case .space:
            togglePlayback()
        case .leftArrow:
            host.skip(byMs: -PlayerControlsConstants.skipIntervalMs)
        case .rightArrow:
            host.skip(byMs: PlayerControlsConstants.skipIntervalMs)
        case .escape:
            onClose()
        default:
            return .ignored
        }
        return .handled
    }

    // Moves the captions the system draws above the bottom controls, or back. The system
    // applies a change from the next caption on.
    private func applyCaptionLift() {
        guard let item = host.player.currentItem else { return }
        guard liftsCaptions else {
            item.textStyleRules = nil
            return
        }
        let position = kCMTextMarkupAttribute_OrthogonalLinePositionPercentageRelativeToWritingDirection as String
        let rule = AVTextStyleRule(textMarkupAttributes: [
            position: PlayerControlsConstants.liftedCaptionLinePercent,
        ])
        item.textStyleRules = rule.map { [$0] }
    }
}
#endif
