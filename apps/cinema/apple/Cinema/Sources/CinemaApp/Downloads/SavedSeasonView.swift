#if os(iOS)
import CinemaCore
import SwiftUI
import UIKit

// Every episode of a series' saved seasons, online and offline: finished downloads play,
// downloads under way show their state, and the rest are greyed out.
struct SavedSeasonView: View {
    let seriesID: String
    let model: DownloadsViewModel
    let router: CinemaRouter
    // False offline, where title pages can't load.
    let isOnline: Bool
    @State private var pendingDelete: DownloadEntry?
    @State private var sections: [SavedSeasonSection] = []
    // Kept from when the view opened, so deleting the last download leaves the title in place.
    @State private var seriesTitle = ""
    @Environment(\.dismiss) private var dismiss

    private var currentSeriesTitle: String {
        for group in model.groups {
            if case .series(let series, _) = group, series.id == seriesID {
                return series.title
            }
        }
        return ""
    }

    // Reread when a download changes state or a playback ends, which moves device positions.
    private var reloadKey: String {
        let states = model.entries.map { "\($0.id)=\($0.state.rawValue)" }.joined(separator: ",")
        return "\(router.playbackRevision)|\(states)"
    }

    var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()

            VStack(spacing: 0) {
                CinemaStickyHeaderBar(
                    title: seriesTitle,
                    isBackgroundVisible: true,
                    onBackTap: { dismiss() }
                )

                List {
                    ForEach(sections) { section in
                        Section {
                            ForEach(section.rows) { row in
                                let liveEntry = row.entry.flatMap { model.engine.entry($0.id) }
                                SavedEpisodeRow(
                                    row: row,
                                    liveEntry: liveEntry,
                                    onPlay: { router.play(.episode(id: row.episode.id)) }
                                )
                                .listRowBackground(CinemaTheme.background)
                                .cardMenu(items: CardMenu.items(
                                    for: .savedEpisode(
                                        id: row.episode.id,
                                        seriesID: seriesID,
                                        entry: liveEntry,
                                        isOnline: isOnline
                                    ),
                                    myList: nil
                                )) {
                                    DownloadMenu.perform($0, router: router) { pendingDelete = liveEntry }
                                }
                            }
                        } header: {
                            Text(section.title)
                                .font(.headline.weight(.bold))
                                .foregroundStyle(CinemaTheme.foreground)
                        }
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .deleteDownloadDialog($pendingDelete, model: model)
        .task(id: reloadKey) {
            if seriesTitle.isEmpty {
                seriesTitle = currentSeriesTitle
            }
            sections = model.savedSeasonSections(seriesID: seriesID)
        }
    }
}

private struct SavedEpisodeRow: View {
    let row: SavedSeasonRow
    // The engine's current copy, so progress moves without rereading the saved seasons.
    let liveEntry: DownloadEntry?
    let onPlay: () -> Void
    @State private var stillImage: UIImage?

    private var isPlayable: Bool {
        liveEntry?.state == .downloaded
    }

    private var code: String {
        CinemaFormatting.episodeCode(season: row.episode.seasonNumber, episode: row.episode.episodeNumber)
    }

    private var title: String {
        row.episode.title.isEmpty ? "Episode \(row.episode.episodeNumber)" : row.episode.title
    }

    private var status: String {
        guard let entry = liveEntry else { return "Not downloaded" }
        if entry.state == .stopped, let reason = entry.stopReason {
            return reason.message
        }
        return DownloadRowText.state(entry.state)
    }

    var body: some View {
        Button(action: onPlay) {
            HStack(alignment: .top, spacing: 12) {
                still
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(row.episode.episodeNumber). \(title)")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(CinemaTheme.foreground)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    let meta = [CinemaFormatting.runtime(minutes: row.episode.runtimeMinutes), status]
                        .filter { !$0.isEmpty }
                        .joined(separator: " • ")
                    Text(meta)
                        .font(.caption)
                        .foregroundStyle(CinemaTheme.mutedForeground)
                    if let entry = liveEntry, entry.isActive || entry.state == .paused {
                        ProgressView(value: min(max(entry.progress, 0), 1))
                            .tint(CinemaTheme.accent)
                    }
                    if !row.episode.overview.isEmpty {
                        Text(row.episode.overview)
                            .font(.footnote)
                            .foregroundStyle(CinemaTheme.mutedForeground)
                            .lineLimit(3)
                            .multilineTextAlignment(.leading)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isPlayable)
        .opacity(liveEntry == nil ? CinemaTheme.unavailableArtOpacity : 1)
        .task(id: row.stillURL) {
            guard let url = row.stillURL else {
                stillImage = nil
                return
            }
            stillImage = await Task.detached { UIImage(contentsOfFile: url.path) }.value
        }
    }

    private var still: some View {
        // An empty address shows the same placeholder as a missing still online.
        SignedArtView(urlString: "", title: code, aspectRatio: 16 / 9)
            .overlay {
                if let stillImage {
                    Image(uiImage: stillImage)
                        .resizable()
                        .scaledToFill()
                }
            }
            .overlay(alignment: .center) {
                if isPlayable {
                    Image(systemName: "play.fill")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.white)
                        .frame(width: 30, height: 30)
                        .background(Color.black.opacity(0.55), in: Circle())
                }
            }
            .overlay(alignment: .bottom) {
                if let fraction = row.resumeFraction {
                    WatchProgressBar(fraction: fraction)
                        .padding(.horizontal, 6)
                        .padding(.bottom, 6)
                }
            }
            .frame(width: 128, height: 72)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}
#endif
