#if os(iOS)
import CinemaCore
import SwiftUI

// A plain vertical bar at the side of the picture that fills with the brightness or the
// volume: brightness on the left, volume on the right. It only shows the level. The swipe
// that sets it is taken by the picture.
struct PlayerLevelBarView: View {
    let bar: PlayerLevelBar

    private static let width: CGFloat = 5
    private static let edgeInset: CGFloat = 28

    private var icon: String {
        switch bar.kind {
        case .brightness:
            "sun.max.fill"
        case .volume:
            bar.level > 0 ? "speaker.wave.2.fill" : "speaker.slash.fill"
        }
    }

    var body: some View {
        VStack(spacing: 10) {
            Color.white.opacity(0.3)
                .overlay(alignment: .bottom) {
                    Color.white
                        .frame(height: PlayerControlsConstants.levelBarLength * bar.level)
                }
                .frame(width: Self.width, height: PlayerControlsConstants.levelBarLength)
                .clipShape(Capsule())
            Image(systemName: icon)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
                // The speaker icons differ in width. The bar must not move when they swap.
                .frame(width: 24, height: 20)
        }
        .shadow(color: .black.opacity(0.6), radius: 6)
        .padding(.horizontal, Self.edgeInset)
        .frame(
            maxWidth: .infinity,
            maxHeight: .infinity,
            alignment: bar.kind == .brightness ? .leading : .trailing
        )
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
#endif
