import SwiftUI

public enum CinemaTheme {
    // Blue-black dark surfaces and LumaVault teal accent matching apps/cinema/web/src/styles.css.
    public static let background = Color(red: 0.047, green: 0.067, blue: 0.090)
    public static let card = Color(red: 0.086, green: 0.114, blue: 0.145)
    public static let elevated = Color(red: 0.114, green: 0.149, blue: 0.188)
    public static let accent = Color(red: 0.059, green: 0.722, blue: 0.647)
    public static let accentForeground = Color(red: 0.055, green: 0.137, blue: 0.133)
    public static let foreground = Color(red: 0.949, green: 0.961, blue: 0.969)
    public static let mutedForeground = Color(red: 0.620, green: 0.675, blue: 0.725)
    public static let border = Color.white.opacity(0.10)
    public static let secondarySurface = Color.white.opacity(0.14)
}

public struct CinemaPrimaryButtonStyle: ButtonStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline.weight(.semibold))
            .foregroundStyle(CinemaTheme.accentForeground)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(CinemaTheme.accent.opacity(configuration.isPressed ? 0.8 : 1))
            )
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

public struct CinemaSecondaryButtonStyle: ButtonStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline.weight(.medium))
            .foregroundStyle(CinemaTheme.foreground)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(CinemaTheme.secondarySurface.opacity(configuration.isPressed ? 0.7 : 1))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(CinemaTheme.border, lineWidth: 1)
            )
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}
