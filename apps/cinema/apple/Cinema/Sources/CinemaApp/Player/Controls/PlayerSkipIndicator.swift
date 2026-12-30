#if os(iOS)
import CinemaCore
import SwiftUI

// Shown on the side of the picture being double tapped: a soft arc, three arrows that light
// in turn, and the running total of the skip run.
struct PlayerSkipIndicator: View {
    let run: PlayerSkipRun

    private var isForward: Bool {
        run.side == .forward
    }

    var body: some View {
        GeometryReader { proxy in
            let sideWidth = proxy.size.width * PlayerControlsConstants.skipZoneShare
            ZStack {
                // An ellipse centred on the side edge, so only its inner half shows. It fades
                // out towards the middle of the picture, with no hard rim.
                Ellipse()
                    .fill(
                        EllipticalGradient(
                            stops: [
                                .init(color: .white.opacity(0.18), location: 0),
                                .init(color: .white.opacity(0.16), location: 0.6),
                                .init(color: .clear, location: 1),
                            ],
                            center: .center,
                            startRadiusFraction: 0,
                            endRadiusFraction: 0.5
                        )
                    )
                    .frame(width: sideWidth * 2.6, height: proxy.size.height * 1.5)
                    .position(x: isForward ? proxy.size.width : 0, y: proxy.size.height / 2)

                VStack(spacing: 8) {
                    arrows
                    Text("\(run.totalSeconds) seconds")
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .contentTransition(.numericText())
                }
                .foregroundStyle(.white)
                .shadow(color: .black.opacity(0.6), radius: 6)
                .position(
                    x: isForward ? proxy.size.width - sideWidth / 2 : sideWidth / 2,
                    y: proxy.size.height / 2
                )
            }
        }
        .ignoresSafeArea()
        .animation(.easeOut(duration: 0.15), value: run.skips)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    // The arrows light one after another in the direction of the skip.
    private var arrows: some View {
        PhaseAnimator([0, 1, 2]) { phase in
            HStack(spacing: 2) {
                ForEach(0..<3, id: \.self) { index in
                    Image(systemName: isForward ? "arrowtriangle.right.fill" : "arrowtriangle.left.fill")
                        .font(.system(size: 16))
                        .opacity((isForward ? index : 2 - index) == phase ? 1 : 0.35)
                }
            }
        } animation: { _ in
            .easeInOut(duration: 0.2)
        }
    }
}
#endif
