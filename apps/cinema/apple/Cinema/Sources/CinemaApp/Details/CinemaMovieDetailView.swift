import CinemaCore
import SwiftUI

public struct CinemaMovieDetailView: View {
    public let movieID: String
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    @State private var viewModel: MovieDetailViewModel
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
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 24) {
                        DetailBackdropHeader(
                            backdropURL: movie.heroBackdropURL,
                            posterURL: movie.posterURL,
                            title: movie.title,
                            meta: movie.meta,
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

                            HStack(spacing: 12) {
                                Button {
                                    router.play(.movie(id: movie.id))
                                } label: {
                                    Label(movie.isResumable ? "Resume" : "Play", systemImage: "play.fill")
                                        .frame(maxWidth: isRegularWidth ? nil : .infinity)
                                }
                                .buttonStyle(CinemaPrimaryButtonStyle())

                                Button {
                                    Task { await viewModel.toggleWatched() }
                                } label: {
                                    Label(
                                        movie.isWatched ? "Watched" : "Mark Watched",
                                        systemImage: movie.isWatched ? "checkmark.circle.fill" : "checkmark.circle"
                                    )
                                }
                                .buttonStyle(CinemaSecondaryButtonStyle())
                                .disabled(viewModel.isUpdatingWatched)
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
                        .padding(.horizontal, isRegularWidth ? 32 : 20)
                        .padding(.bottom, 40)
                    }
                }
                .ignoresSafeArea(edges: .top)
                .refreshable {
                    await viewModel.refresh()
                }
            }
        }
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
}

struct DetailBackdropHeader: View {
    let backdropURL: String
    let posterURL: String
    let title: String
    let meta: [String]
    let isRegularWidth: Bool

    private var headerHeight: CGFloat {
        isRegularWidth ? 420 : 340
    }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            SignedArtView(
                urlString: backdropURL,
                title: title,
                decorative: true
            )
            .frame(maxWidth: .infinity)
            .frame(height: headerHeight)
            .clipped()

            LinearGradient(
                colors: [
                    CinemaTheme.background.opacity(0.2),
                    CinemaTheme.background.opacity(0.65),
                    CinemaTheme.background,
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

                    if !meta.isEmpty {
                        Text(meta.joined(separator: " • "))
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(CinemaTheme.mutedForeground)
                    }
                }
            }
            .padding(.horizontal, isRegularWidth ? 32 : 20)
            .padding(.bottom, 12)
        }
    }
}

struct DetailStatusView: View {
    let icon: String
    let title: String
    let subtitle: String
    let actionTitle: String?
    let action: (() -> Void)?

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
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(CinemaPrimaryButtonStyle())
                    .padding(.top, 4)
            }
        }
        .padding(24)
    }
}
