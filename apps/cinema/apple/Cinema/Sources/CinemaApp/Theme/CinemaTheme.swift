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
    public static let unavailableArtOpacity = 0.4
}

public struct CinemaPrimaryButtonStyle: ButtonStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        #if os(tvOS)
        CinemaTVPrimaryButtonBody(configuration: configuration)
        #else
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
        #endif
    }
}

public struct CinemaSecondaryButtonStyle: ButtonStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        #if os(tvOS)
        CinemaTVSecondaryButtonBody(configuration: configuration)
        #else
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
        #endif
    }
}

public struct CinemaTertiaryButtonStyle: ButtonStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        #if os(tvOS)
        CinemaTVTertiaryButtonBody(configuration: configuration)
        #else
        configuration.label
            .font(.footnote.weight(.medium))
            .foregroundStyle(CinemaTheme.mutedForeground)
            .opacity(configuration.isPressed ? 0.65 : 1)
        #endif
    }
}

#if os(tvOS)
private struct CinemaTVPrimaryButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        configuration.label
            .font(.headline.weight(.semibold))
            .foregroundStyle(CinemaTheme.accentForeground)
            .padding(.horizontal, 28)
            .padding(.vertical, 16)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(CinemaTheme.accent.opacity(configuration.isPressed ? 0.82 : 1))
            )
            .brightness(isFocused ? 0.08 : 0)
            .shadow(color: CinemaTheme.accent.opacity(isFocused ? 0.45 : 0), radius: 20, y: 8)
            .scaleEffect(configuration.isPressed ? 0.97 : (isFocused ? 1.04 : 1))
            .animation(.easeOut(duration: 0.16), value: isFocused)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private struct CinemaTVSecondaryButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        configuration.label
            .font(.headline.weight(.medium))
            .foregroundStyle(isFocused ? CinemaTheme.accentForeground : CinemaTheme.foreground)
            .padding(.horizontal, 28)
            .padding(.vertical, 16)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(
                        isFocused
                            ? Color.white
                            : CinemaTheme.secondarySurface.opacity(configuration.isPressed ? 0.7 : 1)
                    )
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(isFocused ? .clear : CinemaTheme.border, lineWidth: 1)
            )
            .shadow(color: .black.opacity(isFocused ? 0.45 : 0), radius: 18, y: 8)
            .scaleEffect(configuration.isPressed ? 0.97 : (isFocused ? 1.04 : 1))
            .animation(.easeOut(duration: 0.16), value: isFocused)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private struct CinemaTVTertiaryButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        configuration.label
            .font(.callout.weight(.medium))
            .foregroundStyle(isFocused ? CinemaTheme.foreground : CinemaTheme.mutedForeground)
            .padding(.horizontal, 24)
            .padding(.vertical, 12)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(isFocused ? Color.white.opacity(0.16) : .clear)
            )
            .scaleEffect(configuration.isPressed ? 0.97 : (isFocused ? 1.04 : 1))
            .animation(.easeOut(duration: 0.16), value: isFocused)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
#endif

// Shares the Cinema button design across iOS, iPadOS, and tvOS while keeping native .card focus
// lift on Apple TV artwork surfaces.
extension View {
    func cinemaPrimaryButton() -> some View {
        buttonStyle(CinemaPrimaryButtonStyle())
    }

    func cinemaSecondaryButton() -> some View {
        buttonStyle(CinemaSecondaryButtonStyle())
    }

    func cinemaTertiaryButton() -> some View {
        buttonStyle(CinemaTertiaryButtonStyle())
    }

    @ViewBuilder
    func cinemaPosterCardButton() -> some View {
        #if os(tvOS)
        buttonStyle(.card)
        #else
        buttonStyle(.plain)
        #endif
    }
}
