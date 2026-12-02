import CinemaCore
import SwiftUI

public struct CinemaBrowseView: View {
    public let client: any CinemaLibraryClient
    @Bindable public var router: CinemaRouter

    @State private var viewModel: CinemaBrowseViewModel
    @State private var searchText = ""
    @FocusState private var isSearchFocused: Bool
    @Environment(\.horizontalSizeClass) private var sizeClass

    public init(client: any CinemaLibraryClient, router: CinemaRouter) {
        self.client = client
        self.router = router
        _viewModel = State(
            initialValue: CinemaBrowseViewModel(
                client: client,
                initialSegment: router.browseSegment
            )
        )
    }

    public var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()

            VStack(spacing: 0) {
                #if os(iOS)
                CinemaStickyHeaderBar(
                    title: "Browse",
                    isBackgroundVisible: true,
                    onAccountTap: { router.isAccountPresented = true }
                )
                #endif

                #if !os(tvOS)
                searchBar
                    .padding(.horizontal, horizontalPadding)
                    .padding(.top, 8)
                    .padding(.bottom, 6)
                #endif

                Picker("Library section", selection: $router.browseSegment) {
                    ForEach(BrowseSegment.allCases, id: \.self) { segment in
                        Text(segment.rawValue).tag(segment)
                    }
                }
                .pickerStyle(.segmented)
                #if os(tvOS)
                .frame(maxWidth: 460)
                .padding(.top, 20)
                .padding(.bottom, 16)
                #else
                .padding(.horizontal, horizontalPadding)
                .padding(.vertical, 8)
                #endif

                contentBody
            }
        }
        #if os(iOS)
        .toolbar(.hidden, for: .navigationBar)
        #elseif !os(tvOS)
        .navigationTitle("Browse")
        #endif
        .onChange(of: searchText) { _, newValue in
            viewModel.updateSearch(newValue)
        }
        .onChange(of: router.browseSegment) { _, newSegment in
            Task { await viewModel.setSegment(newSegment) }
        }
        .task {
            await viewModel.loadIfNeeded()
        }
    }

    private var searchBar: some View {
        #if os(tvOS)
        HStack(spacing: 16) {
            TextField(
                router.browseSegment == .movies
                    ? "Search movies in library"
                    : "Search series in library",
                text: $searchText
            )
            .focused($isSearchFocused)
            .submitLabel(.search)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .onSubmit {
                isSearchFocused = false
                Task { await viewModel.submitSearch() }
            }

            if !searchText.isEmpty {
                Button("Clear") {
                    searchText = ""
                    viewModel.updateSearch("")
                }
                .buttonStyle(CinemaSecondaryButtonStyle())
            }
        }
        #else
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(CinemaTheme.mutedForeground)

                TextField(
                    "",
                    text: $searchText,
                    prompt: Text(
                        router.browseSegment == .movies
                            ? "Search movies in library"
                            : "Search series in library"
                    )
                    .foregroundStyle(CinemaTheme.mutedForeground)
                )
                .focused($isSearchFocused)
                .foregroundStyle(CinemaTheme.foreground)
                .submitLabel(.search)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .onSubmit {
                    isSearchFocused = false
                    Task { await viewModel.submitSearch() }
                }

                if viewModel.isLoadingInitial && !viewModel.trimmedQuery.isEmpty {
                    ProgressView()
                        .tint(CinemaTheme.accent)
                        .controlSize(.small)
                }

                if !searchText.isEmpty {
                    Button {
                        searchText = ""
                        viewModel.updateSearch("")
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(CinemaTheme.mutedForeground)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear search")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(CinemaTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(isSearchFocused ? CinemaTheme.accent.opacity(0.75) : CinemaTheme.border, lineWidth: 1)
            )

            if isSearchFocused || !searchText.isEmpty {
                Button("Cancel") {
                    searchText = ""
                    viewModel.updateSearch("")
                    isSearchFocused = false
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(CinemaTheme.accent)
                .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.2), value: isSearchFocused || !searchText.isEmpty)
        #endif
    }

    @ViewBuilder
    private var contentBody: some View {
        if viewModel.isLoadingInitial && viewModel.items.isEmpty {
            BrowseSkeletonGrid(columns: gridColumns, horizontalPadding: horizontalPadding)
        } else if let error = viewModel.errorMessage, viewModel.items.isEmpty {
            BrowseMessageView(
                icon: "exclamationmark.triangle",
                title: "Could not load library",
                subtitle: error,
                actionTitle: "Try again"
            ) {
                Task { await viewModel.reload() }
            }
        } else if viewModel.items.isEmpty {
            if !viewModel.trimmedQuery.isEmpty {
                BrowseMessageView(
                    icon: "magnifyingglass",
                    title: "No matches found",
                    subtitle: "No \(router.browseSegment.rawValue.lowercased()) in your library match \"\(viewModel.trimmedQuery)\".",
                    actionTitle: "Clear search"
                ) {
                    searchText = ""
                    viewModel.updateSearch("")
                    isSearchFocused = false
                }
            } else {
                BrowseMessageView(
                    icon: router.browseSegment == .movies ? "film" : "tv",
                    title: "No \(router.browseSegment.rawValue.lowercased()) yet",
                    subtitle: "Titles added to your LumaVault Cinema library will appear here.",
                    actionTitle: "Refresh"
                ) {
                    Task { await viewModel.reload() }
                }
            }
        } else {
            ScrollView(.vertical, showsIndicators: false) {
                if let error = viewModel.errorMessage {
                    HStack(spacing: 10) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(CinemaTheme.accent)
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(CinemaTheme.foreground)
                        Spacer()
                        Button("Retry") {
                            Task { await viewModel.reload() }
                        }
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(CinemaTheme.accent)
                    }
                    .padding(12)
                    .background(CinemaTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(CinemaTheme.border, lineWidth: 1)
                    )
                    .padding(.horizontal, horizontalPadding)
                    .padding(.top, 8)
                }

                LazyVGrid(columns: gridColumns, spacing: gridRowSpacing) {
                    ForEach(viewModel.items) { card in
                        #if os(tvOS)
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
                        .onAppear {
                            Task { await viewModel.loadMoreIfNeeded(currentItemID: card.id) }
                        }
                        #else
                        Button {
                            open(card.route)
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                SignedArtView(
                                    urlString: card.posterURL,
                                    title: card.title,
                                    aspectRatio: 2 / 3
                                )
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(CinemaTheme.border, lineWidth: 1)
                                )

                                Text(card.title)
                                    .font(.subheadline.weight(.medium))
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
                        .buttonStyle(.plain)
                        .onAppear {
                            Task { await viewModel.loadMoreIfNeeded(currentItemID: card.id) }
                        }
                        #endif
                    }
                }
                .padding(.horizontal, horizontalPadding)
                #if os(tvOS)
                .padding(.top, 24)
                #else
                .padding(.top, 8)
                #endif
                .padding(.bottom, 24)

                footerView
                    .padding(.bottom, 32)
            }
            .hideTopScrollEdgeEffect()
            #if os(tvOS)
            .scrollClipDisabled()
            #else
            .scrollDismissesKeyboard(.interactively)
            .refreshable {
                await viewModel.reload()
            }
            #endif
        }
    }

    @ViewBuilder
    private var footerView: some View {
        if viewModel.isLoadingMore {
            ProgressView()
                .tint(CinemaTheme.accent)
                .padding(.vertical, 12)
        } else if let loadMoreError = viewModel.loadMoreError {
            VStack(spacing: 10) {
                Text(loadMoreError)
                    .font(.footnote)
                    .foregroundStyle(CinemaTheme.mutedForeground)
                Button("Retry") {
                    Task { await viewModel.loadMore() }
                }
                .cinemaSecondaryButton()
            }
            .padding(.vertical, 12)
        }
    }

    private var isRegularWidth: Bool {
        #if os(tvOS)
        return true
        #else
        return sizeClass == .regular
        #endif
    }

    private var horizontalPadding: CGFloat {
        #if os(tvOS)
        return 60
        #else
        return isRegularWidth ? 32 : 16
        #endif
    }

    private var gridRowSpacing: CGFloat {
        #if os(tvOS)
        return 36
        #else
        return 18
        #endif
    }

    private var gridColumns: [GridItem] {
        #if os(tvOS)
        return [GridItem(.adaptive(minimum: 220, maximum: 280), spacing: 36)]
        #else
        return [GridItem(.adaptive(minimum: isRegularWidth ? 160 : 110, maximum: 220), spacing: 14)]
        #endif
    }

    private func open(_ route: CinemaDetailRoute) {
        isSearchFocused = false
        switch route {
        case .movie(let id):
            router.openMovie(id)
        case .series(let id):
            router.openSeries(id)
        }
    }
}

private struct BrowseSkeletonGrid: View {
    let columns: [GridItem]
    let horizontalPadding: CGFloat

    var body: some View {
        ScrollView(.vertical, showsIndicators: false) {
            LazyVGrid(columns: columns, spacing: 18) {
                ForEach(0..<12, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(CinemaTheme.card)
                        .aspectRatio(2 / 3, contentMode: .fit)
                }
            }
            .padding(.horizontal, horizontalPadding)
            .padding(.top, 8)
        }
        .hideTopScrollEdgeEffect()
        .redacted(reason: .placeholder)
    }
}

private struct BrowseMessageView: View {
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
            Button(actionTitle, action: action)
                .buttonStyle(CinemaPrimaryButtonStyle())
                .padding(.top, 4)
        }
        .padding(24)
        Spacer()
        #endif
    }
}
