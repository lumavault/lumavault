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
    // True from a tap on the picture until a second tap can no longer make it a double tap.
    @State private var isAwaitingSecondTap = false
    @State private var secondTapTimer: Task<Void, Never>?
    // The size of the whole screen and how much of its bottom is outside the safe area.
    @State private var screen = ScreenGeometry()
    @State private var brightness = ScreenBrightnessSession()

    // The room the top bar and the bottom controls take, which the notices and the card keep
    // out of while the controls show.
    private static let topBarClearance: CGFloat = 64
    private static let bottomControlsClearance: CGFloat = 76 + PlayerControlsConstants.menuButtonSize
    // How far the centre buttons move aside for the next episode card on a phone on its side.
    private static let centreShiftForCard: CGFloat = 120
    // The gap kept between an open edge slider and the top bar and bottom controls.
    private static let edgeSliderGap: CGFloat = 8
    private static let assumedPictureAspect: CGFloat = 16.0 / 9.0

    private var controls: PlayerControlsModel {
        host.controls
    }

    // A narrow iPad window gets the phone layout.
    private var isWide: Bool {
        horizontalSizeClass == .regular
    }

    // Captions are lifted while the bottom controls reach into the picture: a phone on its
    // side, a picture that fills the screen, or a window with only thin bars around the picture.
    private var liftsCaptions: Bool {
        controls.isVisible && gapBelowPicture < screen.bottomInset + Self.bottomControlsClearance
    }

    // The height of the black bar under a picture that is fitted to the screen.
    private var gapBelowPicture: CGFloat {
        guard controls.videoFit == .fit, screen.size.width > 0 else { return 0 }
        let picture = host.player.currentItem?.presentationSize ?? .zero
        // Until the picture size is known it is taken as the common wide shape.
        let aspect = picture.width > 0 && picture.height > 0
            ? picture.width / picture.height
            : Self.assumedPictureAspect
        let pictureHeight = min(screen.size.height, screen.size.width / aspect)
        return (screen.size.height - pictureHeight) / 2
    }

    // On a phone on its side the next episode card reaches the middle of the screen.
    private var cardCrowdsCentre: Bool {
        verticalSizeClass == .compact && session.nextEpisodePrompt != nil
    }

    // An open edge slider fills the room between the top bar and the bottom controls, up to
    // its longest.
    private var edgeSliderLength: CGFloat {
        let room = screen.safeHeight - Self.topBarClearance - Self.bottomControlsClearance - Self.edgeSliderGap * 2
        return max(PlayerControlsConstants.menuButtonSize * 2, min(PlayerControlsConstants.edgeSliderMaxLength, room))
    }

    // The edge buttons sit at mid-height. An open slider moves up to the middle of the room
    // between the top bar and the bottom controls, which is the taller of the two.
    private var openEdgeSliderOffset: CGFloat {
        (Self.topBarClearance - Self.bottomControlsClearance) / 2
    }

    // The edge buttons line up with the top bar, except on an upright phone, where they move
    // out to clear the skip buttons.
    private var edgeSliderInset: CGFloat {
        if isWide {
            return 28
        }
        return verticalSizeClass == .compact ? 16 : 8
    }

    var body: some View {
        ZStack {
            ExternalScreenPanel(player: host.player)

            gestureLayer

            if controls.isVisible {
                scrim
                    .transition(.opacity)
            }

            // The notice takes the centre while a stream refreshes. The second tap of a double
            // tap must reach the picture, not a control that the first tap just brought up under
            // the finger, so the controls take no touches until it can no longer come.
            if isRecovering {
                RefreshingStreamNotice()
            } else if controls.isVisible {
                PlayerCenterControls(host: host, isWide: isWide, onTogglePlayback: togglePlayback)
                    .offset(x: cardCrowdsCentre ? -Self.centreShiftForCard : 0)
                    .allowsHitTesting(!isAwaitingSecondTap)
                    .transition(.opacity)
            }

            if controls.isVisible {
                PlayerEdgeSliderRow(
                    controls: controls,
                    brightness: brightness,
                    openLength: edgeSliderLength,
                    openOffset: openEdgeSliderOffset
                )
                .padding(.horizontal, edgeSliderInset)
                .allowsHitTesting(!isAwaitingSecondTap)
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
                    PlayerMenuRow(host: host)
                }
                .padding(.horizontal, isWide ? 28 : 16)
                .padding(.top, 12)
                .padding(.bottom, 8)
                .allowsHitTesting(!isAwaitingSecondTap)
                .transition(.opacity)
            }
        }
        .onGeometryChange(for: ScreenGeometry.self) { proxy in
            let insets = proxy.safeAreaInsets
            return ScreenGeometry(
                size: CGSize(
                    width: proxy.size.width + insets.leading + insets.trailing,
                    height: proxy.size.height + insets.top + insets.bottom
                ),
                safeHeight: proxy.size.height,
                bottomInset: insets.bottom
            )
        } action: { geometry in
            screen = geometry
        }
        .overlay(alignment: .top) {
            QualityUpgradedNotice(session: session)
                .padding(.top, controls.isVisible ? Self.topBarClearance : 24)
                .accessibilityHidden(controls.isLocked)
        }
        .overlay(alignment: .bottomTrailing) {
            NextEpisodeNotice(session: session)
                .padding(.trailing, 20)
                .padding(.bottom, controls.isVisible ? Self.bottomControlsClearance : 24)
                .accessibilityHidden(controls.isLocked)
        }
        // Over everything, the next episode card included, so a locked screen takes no touch.
        .overlay {
            if controls.isLocked {
                PlayerLockLayer(controls: controls)
            }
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
                noteActivityOrLockedTouch()
            }
        }
        .accessibilityAction(.escape) {
            if !controls.isLocked {
                onClose()
            }
        }
        .accessibilityAction(.magicTap) {
            if !controls.isLocked {
                togglePlayback()
            }
        }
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
        .onDisappear {
            // The picture plays on without these controls in Picture in Picture.
            host.player.currentItem?.textStyleRules = nil
            // The screen goes back to the brightness it had before the slider changed it.
            brightness.restore()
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
                        if down > PlayerControlsConstants.closeSwipeDistance, down > abs(value.translation.width) * 2 {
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
        // A tap away from an open edge slider only shrinks it back.
        if controls.openSlider != nil {
            controls.closeSlider()
            controls.noteActivity()
            return
        }
        secondTapTimer?.cancel()
        if isAwaitingSecondTap {
            isAwaitingSecondTap = false
            host.setVideoFit(controls.videoFit == .fit ? .fill : .fit)
            controls.noteActivity()
        } else {
            isAwaitingSecondTap = true
            controls.toggleVisibility()
            secondTapTimer = Task {
                try? await Task.sleep(for: PlayerControlsConstants.doubleTapWindow)
                guard !Task.isCancelled else { return }
                isAwaitingSecondTap = false
            }
        }
    }

    private func noteActivityOrLockedTouch() {
        if controls.isLocked {
            controls.noteLockedTouch()
        } else {
            controls.noteActivity()
        }
    }

    private func togglePlayback() {
        controls.noteActivity()
        if controls.isPlaying {
            host.pause()
        } else {
            host.play()
        }
    }

    // Any key shows the controls. Space, the arrows and Escape also act. On a locked screen a
    // key only shows the lock icon.
    private func handleKey(_ key: KeyEquivalent) -> KeyPress.Result {
        guard !controls.isLocked else {
            controls.noteLockedTouch()
            return .handled
        }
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
        guard item.textStyleRules == nil else { return }
        let position = kCMTextMarkupAttribute_OrthogonalLinePositionPercentageRelativeToWritingDirection as String
        let rule = AVTextStyleRule(textMarkupAttributes: [
            position: PlayerControlsConstants.liftedCaptionLinePercent,
        ])
        item.textStyleRules = rule.map { [$0] }
    }
}

private struct ScreenGeometry: Equatable {
    var size = CGSize.zero
    // The height inside the safe area.
    var safeHeight: CGFloat = 0
    var bottomInset: CGFloat = 0
}
#endif
