import CinemaCore
import LumaVaultApple
import SwiftUI

public struct CinemaRootView: View {
    @Bindable var session: LumaVaultSession
    @State private var router = CinemaRouter()
    @State private var playerCoordinator = CinemaPlayerCoordinator()
    @State private var clientCache = CinemaClientCache()
    @Environment(\.scenePhase) private var scenePhase

    public init(session: LumaVaultSession) {
        self.session = session
    }

    private var healthMonitorKey: String {
        let active = scenePhase == .active ? "active" : "inactive"
        let host = session.currentSession?.apiURL.absoluteString ?? "none"
        return "\(active)-\(host)"
    }

    public var body: some View {
        Group {
            switch session.state {
            case .loading:
                ZStack {
                    CinemaTheme.background.ignoresSafeArea()
                    ProgressView()
                        .tint(CinemaTheme.accent)
                }

            case .needsServer:
                ConnectServerView(session: session)

            case .needsSetup(let server):
                NeedsSetupView(server: server, session: session)

            case .signedOut(let server):
                SignInView(server: server, pendingCode: nil, session: session)

            case .signingIn(let server, let code):
                SignInView(server: server, pendingCode: code, session: session)

            case .connectionError(_, let message):
                ConnectionErrorView(message: message, session: session)

            case .signedIn(let storedSession, let viewer):
                if CinemaAccess.canWatch(viewer),
                   let client = clientCache.client(for: storedSession, session: session) {
                    CinemaMainShellView(
                        client: client,
                        storedSession: storedSession,
                        viewer: viewer,
                        session: session,
                        router: router,
                        playerCoordinator: playerCoordinator
                    )
                } else {
                    CinemaNotEnabledView(viewer: viewer, session: session)
                }
            }
        }
        .preferredColorScheme(.dark)
        .tint(CinemaTheme.accent)
        .task {
            playerCoordinator.attach(router: router)
            if case .loading = session.state {
                await session.bootstrap()
            }
        }
        .task(id: healthMonitorKey) {
            guard scenePhase == .active, session.currentSession != nil else { return }
            await session.monitorServerHealth()
        }
    }
}

private struct CinemaMainShellView: View {
    let client: any CinemaLibraryClient
    let storedSession: StoredSession
    let viewer: ViewerInfo
    let session: LumaVaultSession
    @Bindable var router: CinemaRouter
    @Bindable var playerCoordinator: CinemaPlayerCoordinator

    var body: some View {
        TabView(selection: $router.selectedTab) {
            NavigationStack(path: $router.homePath) {
                CinemaHomeView(client: client, router: router)
                    #if os(macOS)
                    .toolbar { accountToolbarItem }
                    #endif
                    .navigationDestination(for: CinemaDetailRoute.self) { route in
                        detailDestination(for: route)
                    }
            }
            .tabItem {
                Label("Home", systemImage: "house.fill")
            }
            .tag(CinemaTab.home)

            NavigationStack(path: $router.browsePath) {
                CinemaBrowseView(client: client, router: router)
                    #if os(macOS)
                    .toolbar { accountToolbarItem }
                    #endif
                    .navigationDestination(for: CinemaDetailRoute.self) { route in
                        detailDestination(for: route)
                    }
            }
            .tabItem {
                Label("Browse", systemImage: "square.grid.2x2.fill")
            }
            .tag(CinemaTab.browse)

            #if os(iOS)
            NavigationStack {
                DownloadsView(userID: viewer.user.id, router: router)
            }
            .id(viewer.user.id)
            .tabItem {
                Label("Downloads", systemImage: "arrow.down.circle.fill")
            }
            .tag(CinemaTab.downloads)
            #endif

            #if os(tvOS)
            NavigationStack(path: $router.searchPath) {
                TVSearchView(client: client, router: router)
                    .navigationDestination(for: CinemaDetailRoute.self) { route in
                        detailDestination(for: route)
                    }
            }
            .tabItem {
                Label("Search", systemImage: "magnifyingglass")
            }
            .tag(CinemaTab.search)

            TVAccountTabView(
                storedSession: storedSession,
                viewer: viewer,
                session: session
            )
            .tabItem {
                Label("Account", systemImage: "person.circle")
            }
            .tag(CinemaTab.account)
            #endif
        }
        .background(CinemaTheme.background)
        #if !os(tvOS)
        .sheet(isPresented: $router.isAccountPresented) {
            AccountSheetView(
                storedSession: storedSession,
                viewer: viewer,
                session: session
            )
        }
        #endif
        .onChange(of: router.activePlayback) { _, nextTarget in
            if let nextTarget, router.isPlayerPresented {
                playerCoordinator.start(target: nextTarget)
            }
        }
        .onChange(of: router.isPlayerPresented) { _, presented in
            if presented, let target = router.activePlayback {
                playerCoordinator.start(target: target)
            }
        }
        #if os(iOS) || os(tvOS)
        .fullScreenCover(isPresented: $playerCoordinator.isFullScreenPresented) {
            if let target = playerCoordinator.target {
                CinemaPlayerView(
                    target: target,
                    client: client,
                    coordinator: playerCoordinator,
                    onDismiss: { playerCoordinator.endPlayback() }
                )
            }
        }
        #else
        .sheet(isPresented: $playerCoordinator.isFullScreenPresented) {
            if let target = playerCoordinator.target {
                CinemaPlayerView(
                    target: target,
                    client: client,
                    coordinator: playerCoordinator,
                    onDismiss: { playerCoordinator.endPlayback() }
                )
            }
        }
        #endif
    }

    #if os(macOS)
    @ToolbarContentBuilder
    private var accountToolbarItem: some ToolbarContent {
        ToolbarItem(placement: .automatic) {
            Button {
                router.isAccountPresented = true
            } label: {
                Image(systemName: "person.circle")
                    .foregroundStyle(CinemaTheme.foreground)
            }
            .accessibilityLabel("Account")
        }
    }
    #endif

    @ViewBuilder
    private func detailDestination(for route: CinemaDetailRoute) -> some View {
        switch route {
        case .movie(let id):
            CinemaMovieDetailView(movieID: id, client: client, router: router)
        case .series(let id):
            CinemaSeriesDetailView(seriesID: id, client: client, router: router)
        }
    }
}

// Reuses one ConnectCinemaLibraryClient and its underlying URLSession per signed-in session
// so RPCs like getPlayback share the warm HTTP/2 and TLS connection instead of re-handshaking.
@MainActor
private final class CinemaClientCache {
    private var cachedSession: StoredSession?
    private var cachedClient: (any CinemaLibraryClient)?

    func client(
        for storedSession: StoredSession,
        session: LumaVaultSession
    ) -> (any CinemaLibraryClient)? {
        if cachedSession == storedSession, let cachedClient {
            return cachedClient
        }
        guard let rawClient = session.makeCinemaClient() else {
            return nil
        }
        let created = ConnectCinemaLibraryClient(client: rawClient)
        cachedSession = storedSession
        cachedClient = created
        return created
    }
}
