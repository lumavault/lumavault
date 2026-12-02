import CinemaCore
import LumaVaultSDK
import SwiftUI

public struct CinemaSeriesDetailView: View {
    public let seriesID: String
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    @State private var viewModel: SeriesDetailViewModel
    @State private var isScrolledPastHero = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var sizeClass

    public init(seriesID: String, client: any CinemaLibraryClient, router: CinemaRouter) {
        self.seriesID = seriesID
        self.client = client
        self.router = router
        _viewModel = State(initialValue: SeriesDetailViewModel(seriesID: seriesID, client: client))
    }

    public var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()

            switch viewModel.state {
            case .loading:
                ProgressView("Loading series...")
                    .tint(CinemaTheme.accent)

            case .notFound:
                DetailStatusView(
                    icon: "tv",
                    title: "Series not in library",
                    subtitle: "This series is no longer available in the Cinema library.",
                    actionTitle: nil,
                    action: nil
                )

            case .error(let message):
                DetailStatusView(
                    icon: "exclamationmark.triangle",
                    title: "Could not load series",
                    subtitle: message,
                    actionTitle: "Try again"
                ) {
                    Task { await viewModel.loadIfNeeded() }
                }

            case .loaded(let series):
                GeometryReader { proxy in
                    let safeTop = proxy.safeAreaInsets.top + headerBarHeight
                    let safeLeading = proxy.safeAreaInsets.leading
                    let safeTrailing = proxy.safeAreaInsets.trailing
                    let fullWidth = proxy.size.width + safeLeading + safeTrailing
                    let horizontalPadding: CGFloat = isRegularWidth ? 32 : 20

                    ScrollView(.vertical, showsIndicators: false) {
                        VStack(alignment: .leading, spacing: 24) {
                            DetailBackdropHeader(
                                backdropURL: series.heroBackdropURL,
                                posterURL: series.posterURL,
                                title: series.title,
                                meta: series.meta,
                                width: fullWidth,
                                safeTop: safeTop,
                                safeLeading: safeLeading,
                                safeTrailing: safeTrailing,
                                isRegularWidth: isRegularWidth
                            )

                            VStack(alignment: .leading, spacing: 16) {
                                if let next = series.nextEpisode {
                                    Button {
                                        router.play(.episode(id: next.episode.id))
                                    } label: {
                                        let code = CinemaFormatting.episodeCode(
                                            season: next.episode.seasonNumber,
                                            episode: next.episode.episodeNumber
                                        )
                                        Label(
                                            "\(next.isResume ? "Resume" : "Play") \(code)",
                                            systemImage: "play.fill"
                                        )
                                        .frame(maxWidth: isRegularWidth ? nil : .infinity)
                                    }
                                    .buttonStyle(CinemaPrimaryButtonStyle())
                                }

                                if !series.overview.isEmpty {
                                    Text(series.overview)
                                        .font(.body)
                                        .foregroundStyle(CinemaTheme.foreground.opacity(0.88))
                                        .lineSpacing(4)
                                        .frame(maxWidth: 720, alignment: .leading)
                                }

                                if let actionError = viewModel.actionError {
                                    Text(actionError)
                                        .font(.footnote)
                                        .foregroundStyle(Color.red.opacity(0.92))
                                }

                                if let season = viewModel.activeSeason {
                                    VStack(alignment: .leading, spacing: 4) {
                                        seasonHeader(seasons: series.seasons, activeSeason: season)

                                        LazyVStack(spacing: 0) {
                                            ForEach(Array(season.episodes.enumerated()), id: \.element.id) { index, episode in
                                                EpisodeRow(
                                                    episode: episode,
                                                    isRegularWidth: isRegularWidth,
                                                    isUpdatingWatched: viewModel.updatingEpisodeIDs.contains(episode.id),
                                                    onPlay: { router.play(.episode(id: episode.id)) },
                                                    onToggleWatched: {
                                                        Task { await viewModel.toggleEpisodeWatched(episodeID: episode.id) }
                                                    }
                                                )
                                                if index < season.episodes.count - 1 {
                                                    Rectangle()
                                                        .fill(CinemaTheme.border)
                                                        .frame(height: 1)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            .padding(.leading, safeLeading + horizontalPadding)
                            .padding(.trailing, safeTrailing + horizontalPadding)
                            .padding(.bottom, 40)
                        }
                        .frame(width: fullWidth, alignment: .leading)
                        .reportHeroScrollOffset(coordinateSpace: "cinemaSeriesDetailScroll")
                    }
                    .ignoresSafeArea(edges: [.top, .horizontal])
                    .trackHeroScrollHeader(
                        hasHero: true,
                        threshold: max(backdropContentHeight - 100, 80),
                        coordinateSpace: "cinemaSeriesDetailScroll",
                        isScrolledPastHero: $isScrolledPastHero
                    )
                    .refreshable {
                        await viewModel.refresh()
                    }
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
        #else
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
        if case .loaded(let series) = viewModel.state {
            return series.title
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

    @ViewBuilder
    private func seasonHeader(
        seasons: [Lumavault_Cinema_V1_Season],
        activeSeason: Lumavault_Cinema_V1_Season
    ) -> some View {
        HStack {
            if seasons.count > 1 {
                Menu {
                    ForEach(seasons, id: \.seasonNumber) { candidate in
                        Button {
                            viewModel.selectSeason(candidate.seasonNumber)
                        } label: {
                            HStack {
                                Text(SeriesOrdering.seasonLabel(candidate.seasonNumber))
                                if candidate.seasonNumber == activeSeason.seasonNumber {
                                    Image(systemName: "checkmark")
                                }
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text(SeriesOrdering.seasonLabel(activeSeason.seasonNumber))
                            .font(.headline.weight(.bold))
                        Image(systemName: "chevron.down")
                            .font(.caption.weight(.bold))
                    }
                    .foregroundStyle(CinemaTheme.foreground)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(CinemaTheme.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(CinemaTheme.border, lineWidth: 1)
                    )
                }
            } else {
                Text(SeriesOrdering.seasonLabel(activeSeason.seasonNumber))
                    .font(.title3.weight(.bold))
                    .foregroundStyle(CinemaTheme.foreground)
            }
            Spacer()
        }
        .padding(.top, 8)
    }

    private var isRegularWidth: Bool {
        sizeClass == .regular
    }
}

private struct EpisodeRow: View {
    let episode: Lumavault_Cinema_V1_Episode
    let isRegularWidth: Bool
    let isUpdatingWatched: Bool
    let onPlay: () -> Void
    let onToggleWatched: () -> Void

    private var stillWidth: CGFloat {
        isRegularWidth ? 168 : 128
    }

    private var stillHeight: CGFloat {
        stillWidth * 9 / 16
    }

    private var progress: Lumavault_Cinema_V1_WatchProgress? {
        episode.hasProgress ? episode.progress : nil
    }

    private var progressFraction: Double {
        CinemaFormatting.progressFraction(for: progress)
    }

    private var isWatched: Bool {
        progress?.finished == true
    }

    private var episodeTitle: String {
        episode.title.isEmpty ? "Episode \(episode.episodeNumber)" : episode.title
    }

    private var metadataLine: String {
        var parts = [CinemaFormatting.runtime(minutes: episode.runtimeMinutes)]
        if isRegularWidth && !episode.airDate.isEmpty {
            parts.append(episode.airDate)
        }
        return parts.filter { !$0.isEmpty }.joined(separator: " • ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 12) {
                Button(action: onPlay) {
                    HStack(alignment: .center, spacing: 12) {
                        thumbnail

                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(episode.episodeNumber). \(episodeTitle)")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(CinemaTheme.foreground)
                                .multilineTextAlignment(.leading)
                                .lineLimit(2)

                            if !metadataLine.isEmpty || isWatched {
                                HStack(spacing: 8) {
                                    if !metadataLine.isEmpty {
                                        Text(metadataLine)
                                            .font(.caption)
                                            .foregroundStyle(CinemaTheme.mutedForeground)
                                    }
                                    if isWatched {
                                        HStack(spacing: 3) {
                                            Image(systemName: "checkmark.circle.fill")
                                            Text("Watched")
                                        }
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(CinemaTheme.accent)
                                    }
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                Menu {
                    Button(action: onToggleWatched) {
                        Label(
                            isWatched ? "Mark Unwatched" : "Mark Watched",
                            systemImage: isWatched ? "arrow.uturn.backward" : "checkmark.circle"
                        )
                    }
                    .disabled(isUpdatingWatched)
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(CinemaTheme.mutedForeground)
                        .frame(width: 36, height: 36)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("More options for episode \(episode.episodeNumber)")
            }

            if !episode.overview.isEmpty {
                Button(action: onPlay) {
                    Text(episode.overview)
                        .font(.footnote)
                        .foregroundStyle(CinemaTheme.mutedForeground)
                        .lineSpacing(2)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.vertical, 14)
    }

    private var thumbnail: some View {
        ZStack {
            SignedArtView(
                urlString: episode.stillURL,
                title: CinemaFormatting.episodeCode(
                    season: episode.seasonNumber,
                    episode: episode.episodeNumber
                ),
                aspectRatio: 16 / 9
            )
            .frame(width: stillWidth, height: stillHeight)

            Image(systemName: "play.fill")
                .font(.caption.weight(.bold))
                .foregroundStyle(.white)
                .frame(width: 30, height: 30)
                .background(Color.black.opacity(0.55), in: Circle())
                .overlay(
                    Circle()
                        .stroke(Color.white.opacity(0.35), lineWidth: 1)
                )
        }
        .overlay(alignment: .bottom) {
            // Keep the progress bar strictly inside the fixed thumbnail bounds so its
            // GeometryReader never stretches the thumbnail container across the row.
            if progressFraction > 0 && !isWatched {
                WatchProgressBar(fraction: progressFraction)
                    .padding(.horizontal, 6)
                    .padding(.bottom, 6)
            }
        }
        .frame(width: stillWidth, height: stillHeight)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(CinemaTheme.border, lineWidth: 1)
        )
    }
}
