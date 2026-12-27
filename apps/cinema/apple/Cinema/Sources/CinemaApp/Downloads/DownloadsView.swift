#if os(iOS)
import CinemaCore
import SwiftUI
import UIKit

struct DownloadsView: View {
    let router: CinemaRouter
    @State private var model: DownloadsViewModel?
    @State private var pendingDelete: DownloadEntry?
    // Nil offline, where Download again can't reach the server.
    @State private var starter: DownloadStarter?
    @State private var startMessage: String?
    @State private var openSeriesID: String?

    init(userID: String, client: (any CinemaLibraryClient)? = nil, router: CinemaRouter) {
        self.router = router
        let store = DownloadIndexStore(userID: userID)
        _model = State(initialValue: store.map {
            DownloadsViewModel(engine: .shared, store: $0)
        })
        _starter = State(initialValue: store.flatMap { store in
            client.map { DownloadStarter(client: $0, engine: .shared, store: store) }
        })
    }

    var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()

            VStack(spacing: 0) {
                CinemaStickyHeaderBar(
                    title: "Downloads",
                    isBackgroundVisible: true,
                    onAccountTap: { router.isAccountPresented = true }
                )

                if let model {
                    content(model)
                } else {
                    emptyState(
                        icon: "exclamationmark.triangle",
                        title: "Downloads unavailable",
                        subtitle: "This account can't keep downloads on this device."
                    )
                }
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .navigationDestination(item: $openSeriesID) { seriesID in
            if let model {
                SavedSeasonView(seriesID: seriesID, model: model, router: router, isOnline: starter != nil)
            }
        }
        .task {
            await model?.loadIfNeeded()
        }
        .deleteDownloadDialog($pendingDelete, model: model)
        .alert(
            startMessage ?? "",
            isPresented: Binding(
                get: { startMessage != nil },
                set: { if !$0 { startMessage = nil } }
            )
        ) {
            Button("OK", role: .cancel) {}
        }
    }

    @ViewBuilder
    private func content(_ model: DownloadsViewModel) -> some View {
        if model.isIndexUnreadable {
            emptyState(
                icon: "exclamationmark.triangle",
                title: "Couldn't read your downloads",
                subtitle: "Your downloads list on this device can't be opened."
            )
        } else {
            list(model)
            StorageSummary(usedBytes: model.totalBytes, freeBytes: model.freeBytes)
        }
    }

    @ViewBuilder
    private func list(_ model: DownloadsViewModel) -> some View {
        if let errorMessage = model.errorMessage {
            Text(errorMessage)
                .font(.footnote)
                .foregroundStyle(CinemaTheme.mutedForeground)
                .padding(.horizontal, 16)
                .padding(.top, 8)
        }

        if model.entries.isEmpty {
            emptyState(
                icon: "arrow.down.circle",
                title: "No downloads",
                subtitle: "Movies and episodes you download appear here, ready to watch offline."
            )
        } else {
            List {
                ForEach(model.groups) { group in
                    switch group {
                    case .movie(let entry):
                        row(entry, model: model, isGrouped: false)
                    case .series(let series, let episodes):
                        Section {
                            ForEach(episodes) { entry in
                                row(entry, model: model, isGrouped: true)
                            }
                        } header: {
                            SeriesHeader(
                                title: series.title,
                                posterURL: model.posterURL(for: episodes),
                                onOpen: { openSeriesID = series.id }
                            )
                        }
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
        }
    }

    private func row(_ entry: DownloadEntry, model: DownloadsViewModel, isGrouped: Bool) -> some View {
        DownloadRow(
            entry: entry,
            posterURL: isGrouped ? nil : model.store.posterURL(for: entry),
            isGrouped: isGrouped,
            onPause: { model.pause(entry) },
            onResume: { Task { await model.resume(entry) } },
            onDownloadAgain: starter.map { starter in
                { Task { startMessage = await starter.start(entry.target) } }
            },
            isStarting: starter?.isStarting(entry.target) ?? false,
            isOffline: starter == nil,
            onPlay: { router.play(entry.target) }
        )
            .listRowBackground(CinemaTheme.background)
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button("Delete", systemImage: "trash", role: .destructive) {
                    pendingDelete = entry
                }
            }
            .cardMenu(items: CardMenu.items(for: .download(entry, isOnline: starter != nil), myList: nil)) {
                DownloadMenu.perform($0, router: router) { pendingDelete = entry }
            }
    }

    @ViewBuilder
    private func emptyState(icon: String, title: String, subtitle: String) -> some View {
        Spacer()
        VStack(spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 38))
                .foregroundStyle(CinemaTheme.accent)
            Text(title)
                .font(.title3.weight(.bold))
                .foregroundStyle(CinemaTheme.foreground)
            Text(subtitle)
                .font(.subheadline)
                .foregroundStyle(CinemaTheme.mutedForeground)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 320)
        }
        .padding(24)
        Spacer()
    }
}

// Runs a download row's menu. These rows also show without the server, so they act through
// the router and the tab's own delete confirmation.
@MainActor
enum DownloadMenu {
    static func perform(_ action: CardMenuAction, router: CinemaRouter, delete: () -> Void) {
        switch action {
        case .play(let target, let fromBeginning):
            router.play(target, fromBeginning: fromBeginning)
        case .open(let route):
            router.open(route)
        case .deleteDownload:
            delete()
        case .playNextEpisode, .setWatched, .setOnMyList:
            break
        }
    }
}

extension View {
    // Confirms before a download leaves the device.
    func deleteDownloadDialog(_ pending: Binding<DownloadEntry?>, model: DownloadsViewModel?) -> some View {
        confirmationDialog(
            "Delete download?",
            isPresented: Binding(
                get: { pending.wrappedValue != nil },
                set: { if !$0 { pending.wrappedValue = nil } }
            ),
            titleVisibility: .visible,
            presenting: pending.wrappedValue
        ) { entry in
            Button("Delete Download", role: .destructive) {
                Task { await model?.delete(entry) }
            }
        } message: { entry in
            Text("\(DownloadRowText.deleteName(entry)) will be removed from this device.")
        }
    }
}

enum DownloadRowText {
    static func title(_ entry: DownloadEntry) -> String {
        switch entry.details.title {
        case .movie(let movie):
            return movie.title
        case .episode(let series, _):
            return series.title
        }
    }

    // Names the episode too, since grouped rows show only the episode's own title.
    static func deleteName(_ entry: DownloadEntry) -> String {
        guard let (series, episode) = entry.downloadedEpisode else { return title(entry) }
        return "\(series.title) \(CinemaFormatting.episodeCode(season: episode.seasonNumber, episode: episode.episodeNumber))"
    }

    // Under a series header the episode names the row, and its code moves to the subtitle.
    static func groupedTitle(_ entry: DownloadEntry) -> String {
        guard let episode = entry.downloadedEpisode?.episode else { return title(entry) }
        return episode.title.isEmpty ? "Episode \(episode.episodeNumber)" : episode.title
    }

    static func groupedSubtitle(_ entry: DownloadEntry) -> String {
        guard let episode = entry.downloadedEpisode?.episode else { return subtitle(entry) }
        let parts = [
            CinemaFormatting.episodeCode(season: episode.seasonNumber, episode: episode.episodeNumber),
            CinemaFormatting.runtime(minutes: episode.runtimeMinutes),
        ]
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    static func subtitle(_ entry: DownloadEntry) -> String {
        switch entry.details.title {
        case .movie(let movie):
            let parts = [
                movie.releaseYear > 0 ? String(movie.releaseYear) : "",
                CinemaFormatting.runtime(minutes: movie.runtimeMinutes),
            ]
            return parts.filter { !$0.isEmpty }.joined(separator: " · ")
        case .episode(_, let episode):
            let code = CinemaFormatting.episodeCode(season: episode.seasonNumber, episode: episode.episodeNumber)
            return episode.title.isEmpty ? code : "\(code) · \(episode.title)"
        }
    }

    static func status(_ entry: DownloadEntry, isOffline: Bool) -> String {
        if entry.state == .stopped, let reason = entry.stopReason {
            return reason.message
        }
        let status = "\(state(entry.state)) · \(bytes(entry.bytesDownloaded))"
        return isOffline && entry.state != .downloaded ? "\(status) · Not yet playable offline" : status
    }

    static func state(_ state: DownloadState) -> String {
        switch state {
        case .waiting: return "Waiting"
        case .downloading: return "Downloading"
        case .paused: return "Paused"
        case .downloaded: return "Downloaded"
        case .stopped: return "Stopped"
        }
    }

    static func bytes(_ count: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: count, countStyle: .file)
    }
}

private struct DownloadRow: View {
    let entry: DownloadEntry
    let posterURL: URL?
    // Under a series header, which shows the poster and series title.
    let isGrouped: Bool
    let onPause: () -> Void
    let onResume: () -> Void
    let onDownloadAgain: (() -> Void)?
    let isStarting: Bool
    let isOffline: Bool
    let onPlay: () -> Void
    @State private var posterImage: UIImage?

    var body: some View {
        HStack(spacing: 12) {
            if !isGrouped {
                poster
                    .frame(width: 60, height: 90)
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            }

            VStack(alignment: .leading, spacing: 4) {
                Text(isGrouped ? DownloadRowText.groupedTitle(entry) : DownloadRowText.title(entry))
                    .font(.headline)
                    .foregroundStyle(CinemaTheme.foreground)
                    .lineLimit(2)
                let subtitle = isGrouped ? DownloadRowText.groupedSubtitle(entry) : DownloadRowText.subtitle(entry)
                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.subheadline)
                        .foregroundStyle(CinemaTheme.mutedForeground)
                        .lineLimit(1)
                }
                if entry.state != .downloaded, entry.state != .stopped {
                    ProgressView(value: min(max(entry.progress, 0), 1))
                        .tint(CinemaTheme.accent)
                        .padding(.top, 2)
                }
                Text(DownloadRowText.status(entry, isOffline: isOffline))
                    .font(.caption)
                    .foregroundStyle(CinemaTheme.mutedForeground)
            }
            .accessibilityElement(children: .combine)

            Spacer(minLength: 0)
            control
        }
        .padding(.vertical, 6)
        // Only finished downloads play from the tab; the row's own buttons still take their taps.
        .contentShape(Rectangle())
        .onTapGesture {
            if entry.state == .downloaded { onPlay() }
        }
        .task(id: posterURL) {
            guard let posterURL else {
                posterImage = nil
                return
            }
            posterImage = await Task.detached { UIImage(contentsOfFile: posterURL.path) }.value
        }
    }

    @ViewBuilder
    private var control: some View {
        if entry.state == .downloaded {
            Button("Play", systemImage: "play.circle", action: onPlay)
                .labelStyle(.iconOnly)
                .font(.title2)
                .buttonStyle(.borderless)
                .foregroundStyle(CinemaTheme.accent)
        } else if entry.isActive {
            Button("Pause", systemImage: "pause.circle", action: onPause)
                .labelStyle(.iconOnly)
                .font(.title2)
                .buttonStyle(.borderless)
                .foregroundStyle(CinemaTheme.foreground)
        } else if entry.state == .paused {
            Button("Resume", systemImage: "arrow.down.circle", action: onResume)
                .labelStyle(.iconOnly)
                .font(.title2)
                .buttonStyle(.borderless)
                .foregroundStyle(CinemaTheme.accent)
        } else if entry.state == .stopped, let onDownloadAgain {
            Button("Download again", systemImage: "arrow.clockwise", action: onDownloadAgain)
                .labelStyle(.iconOnly)
                .font(.title2)
                .buttonStyle(.borderless)
                .foregroundStyle(CinemaTheme.accent)
                .disabled(isStarting)
        }
    }

    @ViewBuilder
    private var poster: some View {
        if let posterImage {
            Image(uiImage: posterImage)
                .resizable()
                .scaledToFill()
        } else {
            ZStack {
                CinemaTheme.card
                Image(systemName: "film")
                    .foregroundStyle(CinemaTheme.mutedForeground)
            }
        }
    }
}

// Opens the series' saved season. Plain list headers stick while their rows scroll.
private struct SeriesHeader: View {
    let title: String
    let posterURL: URL?
    let onOpen: () -> Void
    @State private var posterImage: UIImage?

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 12) {
                ZStack {
                    CinemaTheme.card
                    if let posterImage {
                        Image(uiImage: posterImage)
                            .resizable()
                            .scaledToFill()
                    } else {
                        Image(systemName: "tv")
                            .foregroundStyle(CinemaTheme.mutedForeground)
                    }
                }
                .frame(width: 40, height: 60)
                .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))

                Text(title)
                    .font(.title3.weight(.bold))
                    .foregroundStyle(CinemaTheme.foreground)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)

                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(CinemaTheme.mutedForeground)
            }
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows every episode of the series saved on this device")
        .background(CinemaTheme.background)
        .task(id: posterURL) {
            guard let posterURL else {
                posterImage = nil
                return
            }
            posterImage = await Task.detached { UIImage(contentsOfFile: posterURL.path) }.value
        }
    }
}

private struct StorageSummary: View {
    let usedBytes: Int64
    let freeBytes: Int64?

    var body: some View {
        HStack {
            Text("\(DownloadRowText.bytes(usedBytes)) used")
            Spacer()
            if let freeBytes {
                Text("\(DownloadRowText.bytes(freeBytes)) free")
            }
        }
        .font(.footnote)
        .foregroundStyle(CinemaTheme.mutedForeground)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(CinemaTheme.card.ignoresSafeArea(edges: .horizontal))
    }
}
#endif
