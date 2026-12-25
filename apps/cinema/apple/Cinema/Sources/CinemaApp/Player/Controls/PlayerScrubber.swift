#if os(iOS)
import CinemaCore
import SwiftUI

// The position bar with the time played on its left and the time left on its right. Dragging
// moves the shown time with the finger and seeks once, when the finger lifts.
struct PlayerScrubber: View {
    let host: AVPlayerHostController

    private static let trackHeight: CGFloat = 4
    private static let thumbSize: CGFloat = 14
    // Tall enough to catch a finger.
    private static let touchHeight: CGFloat = 36

    private var controls: PlayerControlsModel {
        host.controls
    }

    var body: some View {
        HStack(spacing: 12) {
            timeLabel(CinemaFormatting.timestamp(milliseconds: controls.shownPositionMs))
            bar
            timeLabel("-" + CinemaFormatting.timestamp(milliseconds: controls.timeLeftMs))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Position")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment:
                host.skip(byMs: PlayerControlsConstants.skipIntervalMs)
            case .decrement:
                host.skip(byMs: -PlayerControlsConstants.skipIntervalMs)
            @unknown default:
                break
            }
        }
        .accessibilityValue(Text(spokenPosition))
    }

    private var spokenPosition: String {
        let position = CinemaFormatting.timestamp(milliseconds: controls.shownPositionMs)
        let length = CinemaFormatting.timestamp(milliseconds: controls.durationMs)
        return "\(position) of \(length)"
    }

    private var bar: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let filled = width * controls.progress
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(.white.opacity(0.3))
                    .frame(height: Self.trackHeight)
                Capsule()
                    .fill(CinemaTheme.accent)
                    .frame(width: filled, height: Self.trackHeight)
                Circle()
                    .fill(.white)
                    .frame(width: Self.thumbSize, height: Self.thumbSize)
                    .scaleEffect(controls.isScrubbing ? 1.4 : 1)
                    .offset(x: filled - Self.thumbSize / 2)
            }
            .frame(height: Self.touchHeight)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        guard width > 0 else { return }
                        controls.beginScrub()
                        let share = min(1, max(0, value.location.x / width))
                        controls.scrub(toMs: UInt64(share * Double(controls.durationMs)))
                    }
                    .onEnded { _ in
                        if let targetMs = controls.endScrub() {
                            host.seek(toMs: targetMs)
                        }
                    }
            )
        }
        .frame(height: Self.touchHeight)
    }

    private func timeLabel(_ text: String) -> some View {
        Text(text)
            .font(.footnote.monospacedDigit().weight(.medium))
            .foregroundStyle(.white)
    }
}
#endif
