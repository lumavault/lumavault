#if os(tvOS)
import CinemaCore
import SwiftUI

struct TVSearchView: View {
    let client: any CinemaLibraryClient
    let router: CinemaRouter

    @State private var moviesModel: CinemaBrowseViewModel
    @State private var seriesModel: CinemaBrowseViewModel
    @State private var searchText = ""

    private let columns = [GridItem(.adaptive(minimum: 220, maximum: 280), spacing: 40)]

    init(client: any CinemaLibraryClient, router: CinemaRouter) {
        self.client = client
        self.router = router
        _moviesModel = State(initialValue: CinemaBrowseViewModel(client: client, initialSegment: .movies))
        _seriesModel = State(initialValue: CinemaBrowseViewModel(client: client, initialSegment: .series))
    }

    private var trimmedQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isLoading: Bool {
        moviesModel.isLoadingInitial || seriesModel.isLoadingInitial
    }

    var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()

            if trimmedQuery.isEmpty {
                ContentUnavailableView(
                    "Search Library",
                    systemImage: "magnifyingglass",
                    description: Text("Find movies and series in your LumaVault Cinema library.")
                )
            } else if isLoading && moviesModel.items.isEmpty && seriesModel.items.isEmpty {
                ProgressView("Searching...")
                    .tint(CinemaTheme.accent)
            } else if moviesModel.items.isEmpty && seriesModel.items.isEmpty {
                ContentUnavailableView.search(text: trimmedQuery)
            } else {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 44) {
                        if !moviesModel.items.isEmpty {
                            resultSection(title: "Movies", items: moviesModel.items)
                        }
                        if !seriesModel.items.isEmpty {
                            resultSection(title: "Series", items: seriesModel.items)
                        }
                    }
                    .padding(.horizontal, 60)
                    .padding(.vertical, 32)
                }
                .scrollClipDisabled()
            }
        }
        .searchable(text: $searchText, prompt: "Movies and series")
        .onChange(of: searchText) { _, newValue in
            moviesModel.updateSearch(newValue)
            seriesModel.updateSearch(newValue)
        }
    }

    private func resultSection(title: String, items: [BrowseCard]) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            Text(title)
                .font(.title3.weight(.bold))
                .foregroundStyle(CinemaTheme.foreground)

            LazyVGrid(columns: columns, spacing: 40) {
                ForEach(items) { card in
                    VStack(alignment: .leading, spacing: 12) {
                        Button {
                            open(card.route)
                        } label: {
                            SignedArtView(
                                urlString: card.posterURL,
                                title: card.title,
                                aspectRatio: 2 / 3
                            )
                        }
                        .buttonStyle(.card)
                        .contextMenu {
                            if case .movie(let movieID) = card.route {
                                Button {
                                    router.play(.movie(id: movieID))
                                } label: {
                                    Label("Play", systemImage: "play.fill")
                                }
                            }
                            Button {
                                open(card.route)
                            } label: {
                                Label("View Details", systemImage: "info.circle")
                            }
                        }

                        VStack(alignment: .leading, spacing: 4) {
                            Text(card.title)
                                .font(.headline)
                                .foregroundStyle(CinemaTheme.foreground)
                                .lineLimit(1)
                            if !card.subtitle.isEmpty {
                                Text(card.subtitle)
                                    .font(.caption)
                                    .foregroundStyle(CinemaTheme.mutedForeground)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
            }
        }
    }

    private func open(_ route: CinemaDetailRoute) {
        switch route {
        case .movie(let id):
            router.openMovie(id)
        case .series(let id):
            router.openSeries(id)
        }
    }
}
#endif
