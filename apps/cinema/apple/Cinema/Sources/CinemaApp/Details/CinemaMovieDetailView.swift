import CinemaCore
import SwiftUI

public struct CinemaMovieDetailView: View {
    public let movieID: String
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    @State private var viewModel: MovieDetailViewModel
    @State private var isScrolledPastHero = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var sizeClass

    public init(movieID: String, client: any CinemaLibraryClient, router: CinemaRouter) {
        self.movieID = movieID
        self.client = client
        self.router = router
        _viewModel = State(initialValue: MovieDetailViewModel(movieID: movieID, client: client))
    }

    public var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()

            switch viewModel.state {
            case .loading:
                ProgressView("Loading movie...")
                    .tint(CinemaTheme.accent)

            case .notFound:
                DetailStatusView(
                    icon: "film",
                    title: "Movie not in library",
                    subtitle: "This movie is no longer available in the Cinema library.",
                    actionTitle: nil,
                    action: nil
                )

            case .error(let message):
                DetailStatusView(
                    icon: "exclamationmark.triangle",
                    title: "Could not load movie",
                    subtitle: message,
                    actionTitle: "Try again"
                ) {
                    Task { await viewModel.loadIfNeeded() }
                }

            case .loaded(let movie):
                GeometryReader { proxy in
                    let safeTop = proxy.safeAreaInsets.top + headerBarHeight
                    let safeLeading = proxy.safeAreaInsets.leading
                    let safeTrailing = proxy.safeAreaInsets.trailing
                    let fullWidth = proxy.size.width + safeLeading + safeTrailing
                    #if os(tvOS)
                    let horizontalPadding: CGFloat = 60
                    #else
                    let horizontalPadding: CGFloat = isRegularWidth ? 32 : 20
                    #endif

                    ScrollView(.vertical, showsIndicators: false) {
                        VStack(alignment: .leading, spacing: 24) {
                            DetailBackdropHeader(
                                backdropURL: movie.heroBackdropURL,
                                backdropFullURL: movie.heroBackdropFullURL,
                                posterURL: movie.posterURL,
                                title: movie.title,
                                meta: movie.meta,
                                isWatched: movie.isWatched,
                                width: fullWidth,
                                safeTop: safeTop,
                                safeLeading: safeLeading,
                                safeTrailing: safeTrailing,
                                isRegularWidth: isRegularWidth
                            )

                            VStack(alignment: .leading, spacing: 16) {
                                if movie.isResumable {
                                    VStack(alignment: .leading, spacing: 6) {
                                        WatchProgressBar(fraction: movie.progressFraction)
                                        if let progress = movie.progress {
                                            Text("Resume at \(CinemaFormatting.timestamp(milliseconds: progress.positionMs))")
                                                .font(.caption)
                                                .foregroundStyle(CinemaTheme.mutedForeground)
                                        }
                                    }
                                }

                                HStack(spacing: 16) {
                                    if movie.isAvailable {
                                        Button {
                                            router.play(.movie(id: movie.id))
                                        } label: {
                                            Label(movie.isResumable ? "Resume" : "Play", systemImage: "play.fill")
                                                #if !os(tvOS)
                                                .frame(maxWidth: isRegularWidth ? nil : .infinity, minHeight: 22)
                                                #endif
                                        }
                                        .cinemaPrimaryButton()
                                    } else {
                                        Text("Not available")
                                            .font(.headline)
                                            .foregroundStyle(CinemaTheme.mutedForeground)
                                    }

                                    Menu {
                                        Button {
                                            Task { await viewModel.toggleWatched() }
                                        } label: {
                                            Label(
                                                movie.isWatched ? "Mark Unwatched" : "Mark Watched",
                                                systemImage: movie.isWatched ? "arrow.uturn.backward" : "checkmark.circle"
                                            )
                                        }
                                        .disabled(viewModel.isUpdatingWatched)
                                    } label: {
                                        #if os(tvOS)
                                        Label("More", systemImage: "ellipsis")
                                        #else
                                        Image(systemName: "ellipsis")
                                            .font(.headline.weight(.semibold))
                                            .foregroundStyle(CinemaTheme.foreground)
                                            .frame(width: 46, height: 46)
                                            .background(
                                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                    .fill(CinemaTheme.secondarySurface)
                                            )
                                            .overlay(
                                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                    .stroke(CinemaTheme.border, lineWidth: 1)
                                            )
                                        #endif
                                    }
                                    #if os(tvOS)
                                    .buttonStyle(.bordered)
                                    .tint(.white)
                                    #endif
                                    .accessibilityLabel("More options")
                                }

                                if let actionError = viewModel.actionError {
                                    Text(actionError)
                                        .font(.footnote)
                                        .foregroundStyle(Color.red.opacity(0.92))
                                }

                                if !movie.overview.isEmpty {
                                    Text(movie.overview)
                                        .font(.body)
                                        .foregroundStyle(CinemaTheme.foreground.opacity(0.88))
                                        .lineSpacing(4)
                                        .frame(maxWidth: 720, alignment: .leading)
                                }
                            }
                            .padding(.leading, safeLeading + horizontalPadding)
                            .padding(.trailing, safeTrailing + horizontalPadding)
                            .padding(.bottom, 40)
                        }
                        .frame(width: fullWidth, alignment: .leading)
                        #if !os(tvOS)
                        .reportHeroScrollOffset(coordinateSpace: "cinemaMovieDetailScroll")
                        #endif
                    }
                    .ignoresSafeArea(edges: [.top, .horizontal])
                    #if !os(tvOS)
                    .trackHeroScrollHeader(
                        hasHero: true,
                        threshold: max(backdropContentHeight - 100, 80),
                        coordinateSpace: "cinemaMovieDetailScroll",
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
                title: headerTitle,
                isBackgroundVisible: shouldShowHeader,
                onBackTap: { dismiss() }
            )
        }
        .toolbar(.hidden, for: .navigationBar)
        #elseif !os(tvOS)
        .navigationTitle(headerTitle)
        #endif
        .task {
            await viewModel.loadIfNeeded()
        }
        .onChange(of: router.playbackRevision) { _, _ in
            Task { await viewModel.refresh() }
        }
    }

    private var headerTitle: String {
        if case .loaded(let movie) = viewModel.state {
            return movie.title
        }
        return ""
    }

    private var shouldShowHeader: Bool {
        switch viewModel.state {
        case .loading:
            return false
        case .loaded:
            return isScrolledPastHero
        case .notFound, .error:
            return true
        }
    }

    private var backdropContentHeight: CGFloat {
        isRegularWidth ? 360 : 280
    }

    private var headerBarHeight: CGFloat {
        #if os(iOS)
        CinemaStickyHeaderBar.barHeight
        #else
        0
        #endif
    }

    private var isRegularWidth: Bool {
        #if os(tvOS)
        return true
        #else
        return sizeClass == .regular
        #endif
    }
}

struct DetailBackdropHeader: View {
    let backdropURL: String
    let backdropFullURL: String
    let posterURL: String
    let title: String
    let meta: [String]
    var isWatched: Bool = false
    let width: CGFloat
    let safeTop: CGFloat
    let safeLeading: CGFloat
    let safeTrailing: CGFloat
    let isRegularWidth: Bool

    private var headerHeight: CGFloat {
        #if os(tvOS)
        return 460 + safeTop
        #else
        return (isRegularWidth ? 360 : 280) + safeTop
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
        ZStack(alignment: .bottomLeading) {
            SignedArtView(
                urlString: backdropURL,
                fullURLString: backdropFullURL,
                title: title,
                decorative: true
            )
            .frame(width: width, height: headerHeight)

            LinearGradient(
                stops: [
                    .init(color: CinemaTheme.background.opacity(0.6), location: 0),
                    .init(color: .clear, location: 0.34),
                    .init(color: CinemaTheme.background.opacity(0.55), location: 0.65),
                    .init(color: CinemaTheme.background, location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )

            HStack(alignment: .bottom, spacing: 18) {
                SignedArtView(
                    urlString: posterURL,
                    title: title,
                    aspectRatio: 2 / 3
                )
                .frame(width: isRegularWidth ? 130 : 96, height: isRegularWidth ? 195 : 144)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(CinemaTheme.border, lineWidth: 1)
                )

                VStack(alignment: .leading, spacing: 6) {
                    Text(title)
                        .font(isRegularWidth ? .largeTitle.weight(.heavy) : .title2.weight(.heavy))
                        .foregroundStyle(CinemaTheme.foreground)
                        .lineLimit(3)

                    if !meta.isEmpty || isWatched {
                        HStack(spacing: 8) {
                            if !meta.isEmpty {
                                Text(meta.joined(separator: " • "))
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(CinemaTheme.mutedForeground)
                            }
                            if isWatched {
                                HStack(spacing: 4) {
                                    Image(systemName: "checkmark.circle.fill")
                                    Text("Watched")
                                }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(CinemaTheme.accent)
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, safeTop + 20)
            .padding(.leading, safeLeading + horizontalPadding)
            .padding(.trailing, safeTrailing + horizontalPadding)
            .padding(.bottom, 12)
        }
        .frame(width: width, height: headerHeight)
        .clipped()
    }
}

struct DetailStatusView: View {
    let icon: String
    let title: String
    let subtitle: String
    let actionTitle: String?
    let action: (() -> Void)?

    var body: some View {
        #if os(tvOS)
        ContentUnavailableView {
            Label(title, systemImage: icon)
        } description: {
            Text(subtitle)
        } actions: {
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .cinemaPrimaryButton()
            }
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
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(CinemaPrimaryButtonStyle())
                    .padding(.top, 4)
            }
        }
        .padding(24)
        #endif
    }
}
