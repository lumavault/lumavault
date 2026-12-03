import SwiftUI

public struct WatchProgressBar: View {
    public let fraction: Double

    public init(fraction: Double) {
        self.fraction = min(max(fraction, 0), 1)
    }

    public var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.white.opacity(0.24))
                Capsule()
                    .fill(CinemaTheme.accent)
                    .frame(width: geometry.size.width * fraction)
            }
        }
        .frame(height: 3.5)
        .accessibilityLabel("Watch progress")
        .accessibilityValue("\(Int(round(fraction * 100))) percent")
    }
}
