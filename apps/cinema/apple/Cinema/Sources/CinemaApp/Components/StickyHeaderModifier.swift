import SwiftUI

extension View {
    func hideTopScrollEdgeEffect() -> some View {
        modifier(TopScrollEdgeEffectHiddenModifier())
    }

    #if !os(tvOS)
    func reportHeroScrollOffset(coordinateSpace: String) -> some View {
        modifier(HeroScrollOffsetReporter(coordinateSpace: coordinateSpace))
    }

    func trackHeroScrollHeader(
        hasHero: Bool,
        threshold: CGFloat,
        coordinateSpace: String,
        isScrolledPastHero: Binding<Bool>
    ) -> some View {
        modifier(
            HeroScrollHeaderTracker(
                hasHero: hasHero,
                threshold: threshold,
                coordinateSpace: coordinateSpace,
                isScrolledPastHero: isScrolledPastHero
            )
        )
    }
    #endif
}

#if os(iOS)
// Fixed-height header bar rendered in SwiftUI while the system navigation bar is hidden so
// scrolling up or down never resizes, collapses, or shifts the header vertically.
struct CinemaStickyHeaderBar: View {
    static let barHeight: CGFloat = 44

    let title: String
    let isBackgroundVisible: Bool
    var onBackTap: (() -> Void)? = nil
    var onAccountTap: (() -> Void)? = nil

    var body: some View {
        ZStack {
            Text(title)
                .font(.headline.weight(.bold))
                .foregroundStyle(CinemaTheme.foreground)
                .lineLimit(1)
                .padding(.horizontal, 52)
                .opacity(isBackgroundVisible ? 1 : 0)

            HStack {
                if let onBackTap {
                    Button(action: onBackTap) {
                        Image(systemName: "chevron.left")
                            .font(.headline.weight(.semibold))
                            .foregroundStyle(CinemaTheme.foreground)
                            .frame(width: 44, height: Self.barHeight)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Back")
                }

                Spacer()

                if let onAccountTap {
                    Button(action: onAccountTap) {
                        Image(systemName: "person.circle")
                            .font(.title3)
                            .foregroundStyle(CinemaTheme.foreground)
                            .frame(width: 44, height: Self.barHeight)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Account")
                }
            }
            .padding(.horizontal, 8)
        }
        .frame(height: Self.barHeight)
        .frame(maxWidth: .infinity)
        .background(
            CinemaTheme.background.opacity(0.94)
                .ignoresSafeArea(edges: [.top, .horizontal])
                .opacity(isBackgroundVisible ? 1 : 0)
        )
        .overlay(alignment: .bottom) {
            CinemaTheme.border
                .frame(height: 0.5)
                .ignoresSafeArea(edges: .horizontal)
                .opacity(isBackgroundVisible ? 1 : 0)
        }
    }
}
#endif

private struct TopScrollEdgeEffectHiddenModifier: ViewModifier {
    func body(content: Content) -> some View {
        #if os(iOS)
        if #available(iOS 26.0, *) {
            content.scrollEdgeEffectHidden(true, for: .top)
        } else {
            content
        }
        #else
        content
        #endif
    }
}

#if !os(tvOS)
private struct HeroScrollOffsetReporter: ViewModifier {
    let coordinateSpace: String

    func body(content: Content) -> some View {
        if #available(iOS 18.0, macOS 15.0, *) {
            content
        } else {
            content.background(
                GeometryReader { contentProxy in
                    Color.clear.preference(
                        key: HeroScrollOffsetKey.self,
                        value: -contentProxy.frame(in: .named(coordinateSpace)).minY
                    )
                }
            )
        }
    }
}

private struct HeroScrollHeaderTracker: ViewModifier {
    let hasHero: Bool
    let threshold: CGFloat
    let coordinateSpace: String
    @Binding var isScrolledPastHero: Bool

    func body(content: Content) -> some View {
        if #available(iOS 18.0, macOS 15.0, *) {
            content
                .hideTopScrollEdgeEffect()
                .onScrollGeometryChange(for: Bool.self) { geometry in
                    let offset = geometry.contentOffset.y + geometry.contentInsets.top
                    return !hasHero || offset > threshold
                } action: { _, scrolled in
                    if scrolled != isScrolledPastHero {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            isScrolledPastHero = scrolled
                        }
                    }
                }
        } else {
            content
                .coordinateSpace(name: coordinateSpace)
                .onPreferenceChange(HeroScrollOffsetKey.self) { offset in
                    let scrolled = !hasHero || offset > threshold
                    if scrolled != isScrolledPastHero {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            isScrolledPastHero = scrolled
                        }
                    }
                }
        }
    }
}

private struct HeroScrollOffsetKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}
#endif
