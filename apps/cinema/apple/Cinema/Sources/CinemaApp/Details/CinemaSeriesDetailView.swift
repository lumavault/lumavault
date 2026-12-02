import CinemaCore
import LumaVaultSDK
import SwiftUI

public struct CinemaSeriesDetailView: View {
    public let seriesID: String
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    @State private var viewModel: SeriesDetailViewModel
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
                    let safeTop = proxy.safeAreaInsets.top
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
                                    seasonHeader(seasons: series.seasons, activeSeason: season)

                                    LazyVStack(spacing: 14) {
                                        ForEach(season.episodes, id: \.id) { episode in
                                            EpisodeRowCard(
                                                episode: episode,
                                                isRegularWidth: isRegularWidth,
                                                isUpdatingWatched: viewModel.updatingEpisodeIDs.contains(episode.id),
                                                onPlay: { router.play(.episode(id: episode.id)) },
                                                onToggleWatched: {
                                                    Task { await viewModel.toggleEpisodeWatched(episodeID: episode.id) }
                                                }
                                            )
                                        }
                                    }
                                }
                            }
                            .padding(.leading, safeLeading + horizontalPadding)
                            .padding(.trailing, safeTrailing + horizontalPadding)
                            .padding(.bottom, 40)
                        }
                        .frame(width: fullWidth, alignment: .leading)
                    }
                    .ignoresSafeArea(edges: [.top, .horizontal])
                    .refreshable {
                        await viewModel.refresh()
                    }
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

private struct EpisodeRowCard: View {
    let episode: Lumavault_Cinema_V1_Episode
    let isRegularWidth: Bool
    let isUpdatingWatched: Bool
    let onPlay: () -> Void
    let onToggleWatched: () -> Void

    private var stillWidth: CGFloat {
        isRegularWidth ? 184 : 136
    }

    private var progress: Lumavault_Cinema_V1_WatchProgress? {
        episode.hasProgress ? episode.progress : nil
    }

    private var isWatched: Bool {
        progress?.finished == true
    }

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Button(action: onPlay) {
                ZStack(alignment: .bottomLeading) {
                    SignedArtView(
                        urlString: episode.stillURL,
                        title: CinemaFormatting.episodeCode(
                            season: episode.seasonNumber,
                            episode: episode.episodeNumber
                        ),
                        aspectRatio: 16 / 9
                    )
                    .frame(width: stillWidth, height: stillWidth * 9 / 16)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

                    if CinemaFormatting.progressFraction(for: progress) > 0 {
                        WatchProgressBar(fraction: CinemaFormatting.progressFraction(for: progress))
                            .padding(6)
                    }
                }
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(CinemaTheme.border, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)

            VStack(alignment: .leading, spacing: 4) {
                Button(action: onPlay) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(episode.episodeNumber). \(episode.title.isEmpty ? "Episode \(episode.episodeNumber)" : episode.title)")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(CinemaTheme.foreground)
                            .multilineTextAlignment(.leading)
                            .lineLimit(2)

                        let meta = [
                            CinemaFormatting.runtime(minutes: episode.runtimeMinutes),
                            episode.airDate,
                        ].filter { !$0.isEmpty }
                        if !meta.isEmpty {
                            Text(meta.joined(separator: " • "))
                                .font(.caption)
                                .foregroundStyle(CinemaTheme.mutedForeground)
                        }

                        if !episode.overview.isEmpty {
                            Text(episode.overview)
                                .font(.caption)
                                .foregroundStyle(CinemaTheme.mutedForeground)
                                .lineLimit(isRegularWidth ? 3 : 2)
                                .padding(.top, 2)
                        }
                    }
                }
                .buttonStyle(.plain)
            }

            Spacer(minLength: 4)

            Button(action: onToggleWatched) {
                Image(systemName: isWatched ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(isWatched ? CinemaTheme.accent : CinemaTheme.mutedForeground)
                    .frame(width: 34, height: 34)
            }
            .disabled(isUpdatingWatched)
            .accessibilityLabel(isWatched ? "Mark episode unwatched" : "Mark episode watched")
        }
        .padding(12)
        .background(CinemaTheme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(CinemaTheme.border, lineWidth: 1)
        )
    }
}
