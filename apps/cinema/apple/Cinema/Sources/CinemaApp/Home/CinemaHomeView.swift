import CinemaCore
import SwiftUI

public struct CinemaHomeView: View {
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    @State private var viewModel: CinemaHomeViewModel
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
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: isRegularWidth ? 32 : 24) {
                        if !content.heroes.isEmpty {
                            HeroCarouselView(
                                heroes: content.heroes,
                                isRegularWidth: isRegularWidth,
                                onPrimaryAction: handleHeroAction,
                                onMoreInfo: handleRoute
                            )
                        }

                        if !content.continueWatching.isEmpty {
                            ContinueWatchingRowView(
                                items: content.continueWatching,
                                isRegularWidth: isRegularWidth,
                                onSelect: { router.play($0.target) }
                            )
                        }

                        if !content.recentlyAdded.isEmpty {
                            PosterRowView(
                                title: "Recently Added",
                                items: content.recentlyAdded,
                                isRegularWidth: isRegularWidth,
                                seeAllAction: nil,
                                onSelect: { handleRoute($0.route) }
                            )
                        }

                        if !content.movies.isEmpty {
                            PosterRowView(
                                title: "Movies",
                                items: content.movies,
                                isRegularWidth: isRegularWidth,
                                seeAllAction: { router.openBrowse(.movies) },
                                onSelect: { handleRoute($0.route) }
                            )
                        }

                        if !content.series.isEmpty {
                            PosterRowView(
                                title: "Series",
                                items: content.series,
                                isRegularWidth: isRegularWidth,
                                seeAllAction: { router.openBrowse(.series) },
                                onSelect: { handleRoute($0.route) }
                            )
                        }
                    }
                    .padding(.bottom, 36)
                }
                .ignoresSafeArea(edges: .top)
                .refreshable {
                    await viewModel.refresh()
                }
            }
        }
        .navigationTitle("Cinema")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        #endif
        .task {
            await viewModel.loadIfNeeded()
        }
        .onChange(of: router.playbackRevision) { _, _ in
            Task { await viewModel.refresh() }
        }
    }

    private var isRegularWidth: Bool {
        sizeClass == .regular
    }

    private func handleHeroAction(_ action: HeroPrimaryAction) {
        switch action {
        case .play(let target):
            router.play(target)
        case .openSeries(let id):
            router.openSeries(id)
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
    let isRegularWidth: Bool
    let onPrimaryAction: (HeroPrimaryAction) -> Void
    let onMoreInfo: (CinemaDetailRoute) -> Void

    @State private var currentIndex = 0
    @State private var isUserInteracting = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var heroHeight: CGFloat {
        isRegularWidth ? 540 : 460
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            TabView(selection: $currentIndex) {
                ForEach(Array(heroes.enumerated()), id: \.element.id) { index, hero in
                    HeroSlideCardView(
                        hero: hero,
                        height: heroHeight,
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
            .frame(height: heroHeight)
            .simultaneousGesture(
                DragGesture(minimumDistance: 4)
                    .onChanged { _ in isUserInteracting = true }
                    .onEnded { _ in isUserInteracting = false }
            )

            if heroes.count > 1 {
                HStack(spacing: 6) {
                    ForEach(Array(heroes.enumerated()), id: \.element.id) { index, hero in
                        Button {
                            withAnimation(.easeInOut(duration: 0.25)) {
                                currentIndex = index
                            }
                        } label: {
                            Capsule()
                                .fill(index == currentIndex ? CinemaTheme.accent : Color.white.opacity(0.35))
                                .frame(width: index == currentIndex ? 24 : 8, height: 4)
                        }
                        .accessibilityLabel("Show \(hero.title)")
                    }
                }
                .padding(.bottom, 12)
            }
        }
        .task(id: rotationTaskKey) {
            guard heroes.count > 1, !reduceMotion, !isUserInteracting else { return }
            try? await Task.sleep(for: .seconds(8))
            guard !Task.isCancelled, !isUserInteracting else { return }
            withAnimation(.easeInOut(duration: 0.45)) {
                currentIndex = (currentIndex + 1) % heroes.count
            }
        }
    }

    private var rotationTaskKey: String {
        "\(currentIndex)-\(heroes.count)-\(reduceMotion)-\(isUserInteracting)"
    }
}

private struct HeroSlideCardView: View {
    let hero: HeroSlide
    let height: CGFloat
    let isRegularWidth: Bool
    let onPrimaryAction: (HeroPrimaryAction) -> Void
    let onMoreInfo: (CinemaDetailRoute) -> Void

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            SignedArtView(
                urlString: hero.backdropURL,
                title: hero.title,
                decorative: true
            )
            .frame(maxWidth: .infinity)
            .frame(height: height)
            .clipped()

            LinearGradient(
                colors: [
                    CinemaTheme.background.opacity(0.15),
                    CinemaTheme.background.opacity(0.55),
                    CinemaTheme.background,
                ],
                startPoint: .top,
                endPoint: .bottom
            )

            VStack(alignment: .leading, spacing: 10) {
                Text(hero.title)
                    .font(isRegularWidth ? .system(size: 42, weight: .heavy) : .system(size: 30, weight: .heavy))
                    .foregroundStyle(CinemaTheme.foreground)
                    .lineLimit(2)

                if !hero.meta.isEmpty {
                    Text(hero.meta.joined(separator: " • "))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(CinemaTheme.foreground.opacity(0.78))
                }

                if !hero.overview.isEmpty {
                    Text(hero.overview)
                        .font(.subheadline)
                        .foregroundStyle(CinemaTheme.foreground.opacity(0.85))
                        .lineLimit(isRegularWidth ? 3 : 2)
                        .frame(maxWidth: 560, alignment: .leading)
                }

                HStack(spacing: 12) {
                    Button {
                        onPrimaryAction(hero.primaryAction)
                    } label: {
                        Label(hero.isResume ? "Resume" : "Play", systemImage: "play.fill")
                    }
                    .buttonStyle(CinemaPrimaryButtonStyle())

                    Button {
                        onMoreInfo(hero.infoRoute)
                    } label: {
                        Label("More Info", systemImage: "info.circle")
                    }
                    .buttonStyle(CinemaSecondaryButtonStyle())
                }
                .padding(.top, 4)
            }
            .padding(.horizontal, isRegularWidth ? 32 : 20)
            .padding(.bottom, 34)
        }
    }
}

private struct ContinueWatchingRowView: View {
    let items: [ContinueWatchingCard]
    let isRegularWidth: Bool
    let onSelect: (ContinueWatchingCard) -> Void

    private var cardWidth: CGFloat {
        isRegularWidth ? 290 : 230
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Continue Watching")
                .font(.title3.weight(.bold))
                .foregroundStyle(CinemaTheme.foreground)
                .padding(.horizontal, horizontalPadding)

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 14) {
                    ForEach(items) { item in
                        Button {
                            onSelect(item)
                        } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                ZStack(alignment: .bottomLeading) {
                                    SignedArtView(
                                        urlString: item.artURL,
                                        title: item.title,
                                        aspectRatio: 16 / 9
                                    )
                                    .frame(width: cardWidth)
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                                    LinearGradient(
                                        colors: [.clear, Color.black.opacity(0.75)],
                                        startPoint: .center,
                                        endPoint: .bottom
                                    )
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                                    WatchProgressBar(fraction: item.progressFraction)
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
                    }
                }
                .padding(.horizontal, horizontalPadding)
            }
        }
    }

    private var horizontalPadding: CGFloat {
        isRegularWidth ? 32 : 20
    }
}

private struct PosterRowView: View {
    let title: String
    let items: [HomePosterCard]
    let isRegularWidth: Bool
    let seeAllAction: (() -> Void)?
    let onSelect: (HomePosterCard) -> Void

    private var posterWidth: CGFloat {
        isRegularWidth ? 168 : 132
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(title)
                    .font(.title3.weight(.bold))
                    .foregroundStyle(CinemaTheme.foreground)
                Spacer()
                if let seeAllAction {
                    Button("See all", action: seeAllAction)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(CinemaTheme.accent)
                }
            }
            .padding(.horizontal, horizontalPadding)

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 14) {
                    ForEach(items) { item in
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
                    }
                }
                .padding(.horizontal, horizontalPadding)
            }
        }
    }

    private var horizontalPadding: CGFloat {
        isRegularWidth ? 32 : 20
    }
}

private struct HomeSkeletonView: View {
    let isRegularWidth: Bool

    var body: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 24) {
                Rectangle()
                    .fill(CinemaTheme.card)
                    .frame(height: isRegularWidth ? 540 : 460)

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
    }
}
