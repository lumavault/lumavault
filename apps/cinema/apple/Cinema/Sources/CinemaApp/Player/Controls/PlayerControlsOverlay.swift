#if os(iOS)
import CinemaCore
import SwiftUI

// The iPhone and iPad player controls, drawn over the picture, with the notices and the next
// episode card placed around them.
struct PlayerControlsOverlay: View {
    let host: AVPlayerHostController
    let session: CinemaPlayerSessionModel
    let isRecovering: Bool
    let onClose: () -> Void

    @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn
    @Environment(\.accessibilitySwitchControlEnabled) private var isSwitchControlOn

    private var controls: PlayerControlsModel {
        host.controls
    }

    var body: some View {
        ZStack {
            Color.clear
                .contentShape(Rectangle())
                .ignoresSafeArea()
                .onTapGesture {
                    controls.toggleVisibility()
                }

            if isRecovering {
                RefreshingStreamNotice()
            }

            if controls.isVisible {
                playPauseButton
                    .transition(.opacity)
            }
        }
        .overlay(alignment: .topLeading) {
            if controls.isVisible {
                closeButton
                    .padding(.top, 16)
                    .padding(.leading, 16)
                    .transition(.opacity)
            }
        }
        .overlay(alignment: .top) {
            QualityUpgradedNotice(session: session)
                .padding(.top, 24)
        }
        .overlay(alignment: .bottomTrailing) {
            NextEpisodeNotice(session: session)
                .padding(.trailing, 20)
                .padding(.bottom, 72)
        }
        .animation(.easeInOut(duration: 0.2), value: controls.isVisible)
        .task(id: controls.activityID) {
            let activityID = controls.activityID
            try? await Task.sleep(for: PlayerControlsConstants.hideDelay)
            guard !Task.isCancelled else { return }
            controls.quietDelayElapsed(for: activityID)
        }
        .onChange(of: isVoiceOverOn || isSwitchControlOn, initial: true) { _, isOn in
            controls.setAssistiveTechnologyOn(isOn)
        }
    }

    private var closeButton: some View {
        Button(action: onClose) {
            Image(systemName: "xmark")
                .font(.headline.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 40, height: 40)
                .background(Color.black.opacity(0.55), in: Circle())
        }
        .accessibilityLabel("Close player")
    }

    private var playPauseButton: some View {
        Button {
            controls.noteActivity()
            if controls.isPlaying {
                host.pause()
            } else {
                host.play()
            }
        } label: {
            Image(systemName: controls.isPlaying ? "pause.fill" : "play.fill")
                .font(.system(size: 34, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 76, height: 76)
                .background(Color.black.opacity(0.55), in: Circle())
        }
        .accessibilityLabel(controls.isPlaying ? "Pause" : "Play")
    }
}
#endif
