import CinemaCore
import SwiftUI

public struct CinemaHomeView: View {
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    @State private var viewModel: CinemaHomeViewModel
    @State private var isScrolledPastHero = false
    @Environment(\.horizontalSizeClass) private var sizeClass

    public init(client: any CinemaLibraryClient, router: CinemaRouter) {
        self.client = client
        self.router = router
        _viewModel = State(initialValue: CinemaHomeViewModel(client: client))
    }

    public var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()

            switch viewModel.state {
            case .loading:
                HomeSkeletonView(isRegularWidth: isRegularWidth)

            case .empty:
                HomeMessageView(
                    icon: "film.stack",
                    title: "Your Cinema library is empty",
                    subtitle: "Titles added by your server administrator will appear here.",
                    actionTitle: "Refresh"
                ) {
                    Task { await viewModel.refresh() }
                }

            case .error(let message):
                HomeMessageView(
                    icon: "exclamationmark.triangle",
                    title: "Could not load Cinema",
                    subtitle: message,
                    actionTitle: "Try again"
                ) {
                    Task { await viewModel.loadIfNeeded() }
                }

            case .loaded(let content):
                GeometryReader { proxy in
                    let safeTop = proxy.safeAreaInsets.top + headerBarHeight
                    let safeLeading = proxy.safeAreaInsets.leading
                    let safeTrailing = proxy.safeAreaInsets.trailing
                    let fullWidth = proxy.size.width + safeLeading + safeTrailing
                    let computedHeroHeight = heroHeight(for: proxy.size, safeTop: safeTop)

                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: isRegularWidth ? 32 : 24) {
                            if !content.heroes.isEmpty {
                                HeroCarouselView(
                                    heroes: content.heroes,
                                    width: fullWidth,
                                    height: computedHeroHeight,
                                    safeTop: safeTop,
                                    safeLeading: safeLeading,
                                    safeTrailing: safeTrailing,
                                    isRegularWidth: isRegularWidth,
                                    onPrimaryAction: handleHeroAction,
                                    onMoreInfo: handleRoute
                                )
                            }

                            if !content.continueWatching.isEmpty {
                                ContinueWatchingRowView(
                                    items: content.continueWatching,
                                    safeLeading: safeLeading,
                                    safeTrailing: safeTrailing,
                                    isRegularWidth: isRegularWidth,
                                    onAction: handleContinueWatchingAction,
                                    onOpenDetails: handleRoute
                                )
                            }

                            if !content.recentlyAdded.isEmpty {
                                PosterRowView(
                                    title: "Recently Added",
                                    items: content.recentlyAdded,
                                    safeLeading: safeLeading,
                                    safeTrailing: safeTrailing,
                                    isRegularWidth: isRegularWidth,
                                    seeAllAction: nil,
                                    onSelect: { handleRoute($0.route) },
                                    onPlayMovie: { router.play(.movie(id: $0)) }
                                )
                            }

                            if !content.movies.isEmpty {
                                PosterRowView(
                                    title: "Movies",
                                    items: content.movies,
                                    safeLeading: safeLeading,
                                    safeTrailing: safeTrailing,
                                    isRegularWidth: isRegularWidth,
                                    seeAllAction: { router.openBrowse(.movies) },
                                    onSelect: { handleRoute($0.route) },
                                    onPlayMovie: { router.play(.movie(id: $0)) }
                                )
                            }

                            if !content.series.isEmpty {
                                PosterRowView(
                                    title: "Series",
                                    items: content.series,
                                    safeLeading: safeLeading,
                                    safeTrailing: safeTrailing,
                                    isRegularWidth: isRegularWidth,
                                    seeAllAction: { router.openBrowse(.series) },
                                    onSelect: { handleRoute($0.route) },
                                    onPlayMovie: { router.play(.movie(id: $0)) }
                                )
                            }
                        }
                        .frame(width: fullWidth, alignment: .leading)
                        .padding(.top, content.heroes.isEmpty ? safeTop + 16 : 0)
                        .padding(.bottom, 36)
                        #if !os(tvOS)
                        .reportHeroScrollOffset(coordinateSpace: "cinemaHomeScroll")
                        #endif
                    }
                    .ignoresSafeArea(edges: [.top, .horizontal])
                    #if !os(tvOS)
                    .trackHeroScrollHeader(
                        hasHero: !content.heroes.isEmpty,
                        threshold: max(computedHeroHeight - safeTop - 140, 80),
                        coordinateSpace: "cinemaHomeScroll",
                        isScrolledPastHero: $isScrolledPastHero
                    )
                    .refreshable {
                        await viewModel.refresh()
                    }
                    #endif
                }
            }
        }
        #if os(iOS)
        .overlay(alignment: .top) {
            CinemaStickyHeaderBar(
                title: "Cinema",
                isBackgroundVisible: shouldShowNavBar,
                onAccountTap: { router.isAccountPresented = true }
            )
        }
        .toolbar(.hidden, for: .navigationBar)
        #elseif !os(tvOS)
        .navigationTitle("Cinema")
        #endif
        .task {
            await viewModel.loadIfNeeded()
        }
        .onChange(of: router.playbackRevision) { _, _ in
            Task { await viewModel.refresh() }
        }
    }

    private var headerBarHeight: CGFloat {
        #if os(iOS)
        CinemaStickyHeaderBar.barHeight
        #else
        0
        #endif
    }

    private var shouldShowNavBar: Bool {
        switch viewModel.state {
        case .loading:
            return false
        case .loaded(let content) where !content.heroes.isEmpty:
            return isScrolledPastHero
        case .empty, .error, .loaded:
            return true
        }
    }

    private var isRegularWidth: Bool {
        #if os(tvOS)
        return true
        #else
        return sizeClass == .regular
        #endif
    }

    private func heroHeight(for viewportSize: CGSize, safeTop: CGFloat) -> CGFloat {
        #if os(tvOS)
        let contentHeight = min(max(viewportSize.height * 0.58, 420), 600)
        return contentHeight + safeTop
        #else
        let maxContentHeight: CGFloat = isRegularWidth ? 460 : 380
        let contentHeight = min(max(viewportSize.height * 0.62, 260), maxContentHeight)
        return contentHeight + safeTop
        #endif
    }

    private func handleHeroAction(_ action: HeroPrimaryAction) {
        switch action {
        case .play(let target):
            router.play(target)
        case .openSeries(let id):
            router.openSeries(id)
        }
    }

    private func handleContinueWatchingAction(_ action: ContinueWatchingAction) {
        switch action {
        case .play(let target):
            router.play(target)
        case .openDetails(let route):
            handleRoute(route)
        }
    }

    private func handleRoute(_ route: CinemaDetailRoute) {
        switch route {
        case .movie(let id):
            router.openMovie(id)
        case .series(let id):
            router.openSeries(id)
        }
    }
}

private struct HeroCarouselView: View {
    let heroes: [HeroSlide]
    let width: CGFloat
    let height: CGFloat
    let safeTop: CGFloat
    let safeLeading: CGFloat
    let safeTrailing: CGFloat
    let isRegularWidth: Bool
    let onPrimaryAction: (HeroPrimaryAction) -> Void
    let onMoreInfo: (CinemaDetailRoute) -> Void

    @State private var currentIndex = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .bottom) {
            #if os(tvOS)
            if heroes.indices.contains(currentIndex) {
                HeroSlideCardView(
                    hero: heroes[currentIndex],
                    width: width,
                    height: height,
                    safeTop: safeTop,
                    safeLeading: safeLeading,
                    safeTrailing: safeTrailing,
                    isRegularWidth: isRegularWidth,
                    onPrimaryAction: onPrimaryAction,
                    onMoreInfo: onMoreInfo
                )
                .id(heroes[currentIndex].id)
                .transition(.opacity)
            }
            #else
            TabView(selection: $currentIndex) {
                ForEach(Array(heroes.enumerated()), id: \.element.id) { index, hero in
                    HeroSlideCardView(
                        hero: hero,
                        width: width,
                        height: height,
                        safeTop: safeTop,
                        safeLeading: safeLeading,
                        safeTrailing: safeTrailing,
                        isRegularWidth: isRegularWidth,
                        onPrimaryAction: onPrimaryAction,
                        onMoreInfo: onMoreInfo
                    )
                    .tag(index)
                }
            }
            #if os(iOS)
            .tabViewStyle(.page(indexDisplayMode: .never))
            #endif
            .ignoresSafeArea(edges: [.top, .horizontal])
            .frame(width: width, height: height)
            #endif

            if heroes.count > 1 {
                HStack(spacing: 6) {
                    ForEach(Array(heroes.enumerated()), id: \.element.id) { index, hero in
                        #if os(tvOS)
                        Capsule()
                            .fill(index == currentIndex ? CinemaTheme.accent : Color.white.opacity(0.38))
                            .frame(width: index == currentIndex ? 28 : 10, height: 5)
                        #else
                        Button {
                            withAnimation(.easeInOut(duration: 0.25)) {
                                currentIndex = index
                            }
                        } label: {
                            Capsule()
                                .fill(index == currentIndex ? CinemaTheme.accent : Color.white.opacity(0.38))
                                .frame(width: index == currentIndex ? 24 : 8, height: 4)
                        }
                        .accessibilityLabel("Show \(hero.title)")
                        #endif
                    }
                }
                .padding(.leading, safeLeading)
                .padding(.trailing, safeTrailing)
                .padding(.bottom, 12)
            }
        }
        .frame(width: width, height: height)
        .task(id: rotationTaskKey) {
            guard heroes.count > 1, !reduceMotion else { return }
            try? await Task.sleep(for: .seconds(8))
            guard !Task.isCancelled else { return }
            withAnimation(.easeInOut(duration: 0.45)) {
                currentIndex = (currentIndex + 1) % heroes.count
            }
        }
    }

    private var rotationTaskKey: String {
        "\(currentIndex)-\(heroes.count)-\(reduceMotion)"
    }
}

private struct HeroSlideCardView: View {
    let hero: HeroSlide
    let width: CGFloat
    let height: CGFloat
    let safeTop: CGFloat
    let safeLeading: CGFloat
    let safeTrailing: CGFloat
    let isRegularWidth: Bool
    let onPrimaryAction: (HeroPrimaryAction) -> Void
    let onMoreInfo: (CinemaDetailRoute) -> Void

    private var horizontalPadding: CGFloat {
        #if os(tvOS)
        return 60
        #else
        return isRegularWidth ? 32 : 20
        #endif
    }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            SignedArtView(
                urlString: hero.backdropURL,
                fullURLString: hero.backdropFullURL,
                title: hero.title,
                decorative: true
            )
            .frame(width: width, height: height)

            // Bottom scrim anchors hero typography and blends seamlessly into the rows below.
            LinearGradient(
                stops: [
                    .init(color: .clear, location: 0.0),
                    .init(color: CinemaTheme.background.opacity(0.28), location: 0.42),
                    .init(color: CinemaTheme.background.opacity(0.84), location: 0.78),
                    .init(color: CinemaTheme.background, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(width: width, height: height)

            VStack(alignment: .leading, spacing: 10) {
                Text(hero.title)
                    .font(isRegularWidth ? .system(size: 40, weight: .heavy) : .system(size: 30, weight: .heavy))
                    .foregroundStyle(CinemaTheme.foreground)
                    .lineLimit(2)
                    .shadow(color: .black.opacity(0.45), radius: 8, y: 2)

                if !hero.meta.isEmpty {
                    Text(hero.meta.joined(separator: " • "))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(CinemaTheme.foreground.opacity(0.84))
                }

                if !hero.overview.isEmpty {
                    Text(hero.overview)
                        .font(.subheadline)
                        .foregroundStyle(CinemaTheme.foreground.opacity(0.88))
                        .lineLimit(isRegularWidth ? 3 : 2)
                        .frame(maxWidth: 540, alignment: .leading)
                }

                HStack(spacing: 16) {
                    Button {
                        onPrimaryAction(hero.primaryAction)
                    } label: {
                        Label(hero.isResume ? "Resume" : "Play", systemImage: "play.fill")
                    }
                    .cinemaPrimaryButton()

                    Button {
                        onMoreInfo(hero.infoRoute)
                    } label: {
                        Label("More Info", systemImage: "info.circle")
                    }
                    .cinemaSecondaryButton()
                }
                .padding(.top, 4)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, safeTop + 20)
            .padding(.leading, safeLeading + horizontalPadding)
            .padding(.trailing, safeTrailing + horizontalPadding)
            .padding(.bottom, 34)
        }
        .frame(width: width, height: height)
        .clipped()
    }
}

private struct ContinueWatchingRowView: View {
    let items: [ContinueWatchingCard]
    let safeLeading: CGFloat
    let safeTrailing: CGFloat
    let isRegularWidth: Bool
    let onAction: (ContinueWatchingAction) -> Void
    let onOpenDetails: (CinemaDetailRoute) -> Void

    private func select(_ item: ContinueWatchingCard) {
        if let action = item.primaryAction {
            onAction(action)
        }
    }

    private var cardWidth: CGFloat {
        #if os(tvOS)
        return 420
        #else
        return isRegularWidth ? 290 : 230
        #endif
    }

    private var cardSpacing: CGFloat {
        #if os(tvOS)
        return 40
        #else
        return 14
        #endif
    }

    private var horizontalPadding: CGFloat {
        #if os(tvOS)
        return 60
        #else
        return isRegularWidth ? 32 : 20
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Continue Watching")
                .font(.title3.weight(.bold))
                .foregroundStyle(CinemaTheme.foreground)
                .padding(.leading, safeLeading + horizontalPadding)
                .padding(.trailing, safeTrailing + horizontalPadding)

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: cardSpacing) {
                    ForEach(items) { item in
                        #if os(tvOS)
                        VStack(alignment: .leading, spacing: 12) {
                            Button {
                                select(item)
                            } label: {
                                ZStack(alignment: .bottomLeading) {
                                    SignedArtView(
                                        urlString: item.artURL,
                                        title: item.title,
                                        aspectRatio: 16 / 9
                                    )
                                    .frame(width: cardWidth, height: cardWidth * 9 / 16)
                                    .opacity(item.isAvailable ? 1 : CinemaTheme.unavailableArtOpacity)

                                    LinearGradient(
                                        colors: [.clear, Color.black.opacity(0.75)],
                                        startPoint: .center,
                                        endPoint: .bottom
                                    )

                                    ContinueWatchingStatusView(item: item)
                                        .padding(14)
                                }
                                .frame(width: cardWidth, height: cardWidth * 9 / 16)
                            }
                            .buttonStyle(.card)
                            .disabled(item.primaryAction == nil)
                            .contextMenu {
                                if item.isAvailable {
                                    Button {
                                        select(item)
                                    } label: {
                                        Label("Resume", systemImage: "play.fill")
                                    }
                                }
                                if let route = item.detailRoute {
                                    Button {
                                        onOpenDetails(route)
                                    } label: {
                                        Label("View Details", systemImage: "info.circle")
                                    }
                                }
                            }

                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.title)
                                    .font(.headline)
                                    .foregroundStyle(CinemaTheme.foreground)
                                    .lineLimit(1)

                                if !item.subtitle.isEmpty {
                                    Text(item.subtitle)
                                        .font(.caption)
                                        .foregroundStyle(CinemaTheme.mutedForeground)
                                        .lineLimit(1)
                                }
                            }
                            .frame(width: cardWidth, alignment: .leading)
                        }
                        #else
                        Button {
                            select(item)
                        } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                ZStack(alignment: .bottomLeading) {
                                    SignedArtView(
                                        urlString: item.artURL,
                                        title: item.title,
                                        aspectRatio: 16 / 9
                                    )
                                    .frame(width: cardWidth, height: cardWidth * 9 / 16)
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                    .opacity(item.isAvailable ? 1 : CinemaTheme.unavailableArtOpacity)

                                    LinearGradient(
                                        colors: [.clear, Color.black.opacity(0.75)],
                                        startPoint: .center,
                                        endPoint: .bottom
                                    )
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                                    ContinueWatchingStatusView(item: item)
                                        .padding(10)
                                }
                                .frame(width: cardWidth, height: cardWidth * 9 / 16)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(CinemaTheme.border, lineWidth: 1)
                                )

                                Text(item.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(CinemaTheme.foreground)
                                    .lineLimit(1)

                                if !item.subtitle.isEmpty {
                                    Text(item.subtitle)
                                        .font(.caption)
                                        .foregroundStyle(CinemaTheme.mutedForeground)
                                        .lineLimit(1)
                                }
                            }
                            .frame(width: cardWidth, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .disabled(item.primaryAction == nil)
                        #endif
                    }
                }
                #if os(tvOS)
                .padding(.vertical, 24)
                #endif
            }
            #if os(tvOS)
            .scrollClipDisabled()
            #endif
            .contentMargins(.leading, safeLeading + horizontalPadding, for: .scrollContent)
            .contentMargins(.trailing, safeTrailing + horizontalPadding, for: .scrollContent)
        }
    }
}

private struct ContinueWatchingStatusView: View {
    let item: ContinueWatchingCard

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !item.isAvailable {
                Text("Not available")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(CinemaTheme.foreground)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(Color.black.opacity(0.6)))
            }
            WatchProgressBar(fraction: item.progressFraction)
        }
    }
}

private struct PosterRowView: View {
    let title: String
    let items: [HomePosterCard]
    let safeLeading: CGFloat
    let safeTrailing: CGFloat
    let isRegularWidth: Bool
    let seeAllAction: (() -> Void)?
    let onSelect: (HomePosterCard) -> Void
    let onPlayMovie: (String) -> Void

    private var posterWidth: CGFloat {
        #if os(tvOS)
        return 240
        #else
        return isRegularWidth ? 168 : 132
        #endif
    }

    private var posterSpacing: CGFloat {
        #if os(tvOS)
        return 40
        #else
        return 14
        #endif
    }

    private var horizontalPadding: CGFloat {
        #if os(tvOS)
        return 60
        #else
        return isRegularWidth ? 32 : 20
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(title)
                    .font(.title3.weight(.bold))
                    .foregroundStyle(CinemaTheme.foreground)
                Spacer()
                if let seeAllAction {
                    #if os(tvOS)
                    Button("See All", action: seeAllAction)
                        .cinemaSecondaryButton()
                    #else
                    Button("See all", action: seeAllAction)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(CinemaTheme.accent)
                    #endif
                }
            }
            .padding(.leading, safeLeading + horizontalPadding)
            .padding(.trailing, safeTrailing + horizontalPadding)

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: posterSpacing) {
                    ForEach(items) { item in
                        #if os(tvOS)
                        VStack(alignment: .leading, spacing: 12) {
                            Button {
                                onSelect(item)
                            } label: {
                                SignedArtView(
                                    urlString: item.posterURL,
                                    title: item.title,
                                    aspectRatio: 2 / 3
                                )
                                .frame(width: posterWidth, height: posterWidth * 1.5)
                            }
                            .buttonStyle(.card)
                            .contextMenu {
                                if case .movie(let movieID) = item.route {
                                    Button {
                                        onPlayMovie(movieID)
                                    } label: {
                                        Label("Play", systemImage: "play.fill")
                                    }
                                }
                                Button {
                                    onSelect(item)
                                } label: {
                                    Label("View Details", systemImage: "info.circle")
                                }
                            }

                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.title)
                                    .font(.headline)
                                    .foregroundStyle(CinemaTheme.foreground)
                                    .lineLimit(1)

                                if !item.subtitle.isEmpty {
                                    Text(item.subtitle)
                                        .font(.caption)
                                        .foregroundStyle(CinemaTheme.mutedForeground)
                                        .lineLimit(1)
                                }
                            }
                            .frame(width: posterWidth, alignment: .leading)
                        }
                        #else
                        Button {
                            onSelect(item)
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                SignedArtView(
                                    urlString: item.posterURL,
                                    title: item.title,
                                    aspectRatio: 2 / 3
                                )
                                .frame(width: posterWidth, height: posterWidth * 1.5)
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(CinemaTheme.border, lineWidth: 1)
                                )

                                Text(item.title)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(CinemaTheme.foreground)
                                    .lineLimit(1)

                                if !item.subtitle.isEmpty {
                                    Text(item.subtitle)
                                        .font(.caption)
                                        .foregroundStyle(CinemaTheme.mutedForeground)
                                        .lineLimit(1)
                                }
                            }
                            .frame(width: posterWidth, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        #endif
                    }
                }
                #if os(tvOS)
                .padding(.vertical, 24)
                #endif
            }
            #if os(tvOS)
            .scrollClipDisabled()
            #endif
            .contentMargins(.leading, safeLeading + horizontalPadding, for: .scrollContent)
            .contentMargins(.trailing, safeTrailing + horizontalPadding, for: .scrollContent)
        }
    }
}

private struct HomeSkeletonView: View {
    let isRegularWidth: Bool

    var body: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 24) {
                Rectangle()
                    .fill(CinemaTheme.card)
                    .frame(height: isRegularWidth ? 500 : 420)

                ForEach(0..<2, id: \.self) { _ in
                    VStack(alignment: .leading, spacing: 12) {
                        RoundedRectangle(cornerRadius: 6)
                            .fill(CinemaTheme.card)
                            .frame(width: 140, height: 20)
                        HStack(spacing: 14) {
                            ForEach(0..<4, id: \.self) { _ in
                                RoundedRectangle(cornerRadius: 12)
                                    .fill(CinemaTheme.card)
                                    .frame(width: isRegularWidth ? 168 : 132, height: (isRegularWidth ? 168 : 132) * 1.5)
                            }
                        }
                    }
                    .padding(.horizontal, isRegularWidth ? 32 : 20)
                }
            }
        }
        .ignoresSafeArea(edges: .top)
        .hideTopScrollEdgeEffect()
        .redacted(reason: .placeholder)
    }
}

private struct HomeMessageView: View {
    let icon: String
    let title: String
    let subtitle: String
    let actionTitle: String
    let action: () -> Void

    var body: some View {
        #if os(tvOS)
        ContentUnavailableView {
            Label(title, systemImage: icon)
        } description: {
            Text(subtitle)
        } actions: {
            Button(actionTitle, action: action)
                .cinemaPrimaryButton()
        }
        #else
        VStack(spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 40))
                .foregroundStyle(CinemaTheme.accent)
            Text(title)
                .font(.title3.weight(.bold))
                .foregroundStyle(CinemaTheme.foreground)
            Text(subtitle)
                .font(.subheadline)
                .foregroundStyle(CinemaTheme.mutedForeground)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 320)
            Button(actionTitle, action: action)
                .buttonStyle(CinemaPrimaryButtonStyle())
                .padding(.top, 4)
        }
        .padding(24)
        #endif
    }
}
