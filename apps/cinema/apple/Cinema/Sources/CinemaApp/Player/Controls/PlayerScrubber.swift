#if os(iOS)
import CinemaCore
import SwiftUI

// The position bar with the time played on its left and the time left on its right. Dragging
// moves the shown time with the finger and seeks once, when the finger lifts.
struct PlayerScrubber: View {
    let host: AVPlayerHostController

    // True while a finger is on the bar. The system sets it back when the touch ends or is
    // taken away, for example by a swipe to the Home Screen.
    @GestureState private var isTouched = false

    private static let trackHeight: CGFloat = 4
    private static let thumbSize: CGFloat = 14
    // Tall enough to catch a finger.
    private static let touchHeight: CGFloat = 36

    private var controls: PlayerControlsModel {
        host.controls
    }

    var body: some View {
        HStack(spacing: 12) {
            timeLabel(CinemaFormatting.timestamp(milliseconds: controls.shownPositionMs), alignment: .leading)
            bar
            timeLabel("-" + CinemaFormatting.timestamp(milliseconds: controls.timeLeftMs), alignment: .trailing)
        }
        // Larger text than this would run the time labels over the ends of the bar.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Position")
        .accessibilityValue(spokenPosition)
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
                    .updating($isTouched) { _, isTouched, _ in
                        isTouched = true
                    }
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
        .onChange(of: isTouched) { _, isTouched in
            // A touch that was taken away never ends the drag, so its scrub is dropped here.
            if !isTouched {
                _ = controls.endScrub()
            }
        }
    }

    // Each label keeps the width of the longest time the title can show, so the bar does not
    // change length as the digits do.
    private func timeLabel(_ text: String, alignment: Alignment) -> some View {
        Text("-" + CinemaFormatting.timestamp(milliseconds: controls.durationMs))
            .hidden()
            .overlay(alignment: alignment) {
                Text(text)
                    .fixedSize()
            }
            .font(.footnote.monospacedDigit().weight(.medium))
            .foregroundStyle(.white)
    }
}
#endif
