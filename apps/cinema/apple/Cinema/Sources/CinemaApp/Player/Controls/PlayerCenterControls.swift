#if os(iOS)
import CinemaCore
import SwiftUI

// Play or pause with a skip button on each side. A spinner takes the place of play or pause
// while the player waits for data.
struct PlayerCenterControls: View {
    let host: AVPlayerHostController
    // True in a wide window, which has room for larger buttons set further apart.
    let isWide: Bool

    private var controls: PlayerControlsModel {
        host.controls
    }

    var body: some View {
        HStack(spacing: isWide ? 72 : 40) {
            skipButton(
                icon: "gobackward.10",
                label: "Skip back 10 seconds",
                deltaMs: -PlayerControlsConstants.skipIntervalMs
            )
            playPauseButton
            skipButton(
                icon: "goforward.10",
                label: "Skip forward 10 seconds",
                deltaMs: PlayerControlsConstants.skipIntervalMs
            )
        }
    }

    private var playButtonSize: CGFloat {
        isWide ? 88 : 72
    }

    @ViewBuilder
    private var playPauseButton: some View {
        if controls.isWaitingForData {
            ProgressView()
                .controlSize(.large)
                .tint(.white)
                .frame(width: playButtonSize, height: playButtonSize)
                .accessibilityLabel("Loading")
        } else {
            Button {
                controls.noteActivity()
                if controls.isPlaying {
                    host.pause()
                } else {
                    host.play()
                }
            } label: {
                Image(systemName: controls.isPlaying ? "pause.fill" : "play.fill")
                    .font(.system(size: isWide ? 40 : 32, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: playButtonSize, height: playButtonSize)
                    .background(Color.black.opacity(0.55), in: Circle())
            }
            .accessibilityLabel(controls.isPlaying ? "Pause" : "Play")
        }
    }

    private func skipButton(icon: String, label: String, deltaMs: Int64) -> some View {
        Button {
            controls.noteActivity()
            host.skip(byMs: deltaMs)
        } label: {
            Image(systemName: icon)
                .font(.system(size: isWide ? 30 : 26, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 56, height: 56)
                .background(Color.black.opacity(0.55), in: Circle())
        }
        .accessibilityLabel(label)
    }
}
#endif
