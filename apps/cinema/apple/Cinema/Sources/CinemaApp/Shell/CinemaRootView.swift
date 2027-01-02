import CinemaCore
import LumaVaultApple
import SwiftUI

public struct CinemaRootView: View {
    @Bindable var session: LumaVaultSession
    @State private var router = CinemaRouter()
    @State private var playerCoordinator = CinemaPlayerCoordinator()
    @State private var clientCache = CinemaClientCache()
    @State private var updateGate = UpdateGate()
    #if os(iOS)
    @State private var offlineGate = OfflineGate()
    @State private var downloadOwner = DownloadOwner(engine: .shared)
    @State private var fileChangeCheck: FileChangeCheck?
    #endif
    @Environment(\.scenePhase) private var scenePhase

    public init(session: LumaVaultSession) {
        self.session = session
    }

    private var healthMonitorKey: String {
        let active = scenePhase == .active ? "active" : "inactive"
        let host = session.currentSession?.apiURL.absoluteString ?? "none"
        return "\(active)-\(host)"
    }

    private var showsUpdate: Bool {
        updateGate.showsUpdate(needsUpdate: session.needsUpdate, isPlaying: playerCoordinator.target != nil)
    }

    // The user ID whose downloads replace the connection error or update screen, if any.
    private var offlineUserID: String? {
        #if os(iOS)
        return offlineGate.offlineUserID(for: session.state, isUpdateShown: showsUpdate)
        #else
        return nil
        #endif
    }

    // True while the screen can play: the full app, or the offline Downloads view. The player
    // closes when anything else shows, as it did when it lived inside the full app.
    private var canHostPlayer: Bool {
        switch session.state {
        case .signedIn(_, let viewer):
            return CinemaAccess.canWatch(viewer)
        case .connectionError:
            return offlineUserID != nil
        default:
            return false
        }
    }

    // Changes each time the app reaches the server and confirms the viewer, including on
    // coming back from the connection error screen. Nil while the app is too old for the server,
    // so progress watched meanwhile stays queued until the update.
    private var reachedServerKey: String? {
        guard !session.needsUpdate, case .signedIn(_, let viewer) = session.state else { return nil }
        return "\(viewer.user.id)-\(CinemaAccess.canWatch(viewer))"
    }

    // Changes when the app comes to the front and when the confirmed viewer or their
    // downloads' readiness changes.
    private var fileChangeCheckKey: String {
        var ready = false
        if case .signedIn(_, let viewer) = session.state {
            ready = isReady(for: viewer)
        }
        return "\(scenePhase == .active)-\(reachedServerKey ?? "none")-\(ready)"
    }

    // False until no one else's downloads are on the device, so the app never opens over them.
    private func isReady(for viewer: ViewerInfo) -> Bool {
        #if os(iOS)
        return downloadOwner.isReady(for: viewer.user.id)
        #else
        return true
        #endif
    }

    // The person whose finished downloads the player plays from the device, online or offline.
    private var playerDownloads: (any LocalPlaybackSource)? {
        #if os(iOS)
        let userID: String?
        switch session.state {
        case .signedIn where showsUpdate:
            userID = offlineUserID
        case .signedIn(_, let viewer) where isReady(for: viewer):
            userID = viewer.user.id
        case .connectionError:
            userID = offlineUserID
        default:
            userID = nil
        }
        return userID.flatMap { DownloadIndexStore(userID: $0) }.map {
            DownloadPlaybackSource(store: $0, engine: .shared)
        }
        #else
        return nil
        #endif
    }

    private var playerClient: (any CinemaLibraryClient)? {
        guard let storedSession = session.currentSession else { return nil }
        return clientCache.client(for: storedSession, session: session)
    }

    public var body: some View {
        // A ZStack, not the Group, carries the player and the launch and health tasks: modifiers
        // on a Group apply to each child, so they would restart whenever the screen changes.
        ZStack {
            Group {
                switch session.state {
                case _ where showsUpdate:
                    updateView

                case .loading:
                    loadingView

                case .needsServer:
                    ConnectServerView(session: session)

                case .needsSetup(let server):
                    NeedsSetupView(server: server, session: session)

                case .signedOut(let server):
                    SignInView(server: server, pendingCode: nil, session: session)

                case .signingIn(let server, let code):
                    SignInView(server: server, pendingCode: code, session: session)

                case .connectionError(_, let message):
                    #if os(iOS)
                    if let offlineUserID {
                        OfflineDownloadsView(
                            userID: offlineUserID,
                            session: session,
                            isUpdateShown: false,
                            router: router
                        )
                    } else {
                        ConnectionErrorView(message: message, session: session)
                    }
                    #else
                    ConnectionErrorView(message: message, session: session)
                    #endif

                case .signedIn(_, let viewer) where !isReady(for: viewer):
                    loadingView

                case .signedIn(let storedSession, let viewer):
                    if CinemaAccess.canWatch(viewer),
                       let client = clientCache.client(for: storedSession, session: session) {
                        CinemaMainShellView(
                            client: client,
                            storedSession: storedSession,
                            viewer: viewer,
                            session: session,
                            router: router
                        )
                    } else {
                        CinemaNotEnabledView(viewer: viewer, session: session)
                    }
                }
            }
        }
        .modifier(CinemaPlayerHost(
            client: playerClient,
            localSource: playerDownloads,
            isOnline: { [session, updateGate] in
                // An app the server no longer supports plays downloads as if offline.
                if !updateGate.isShown, case .signedIn = session.state { return true }
                return false
            },
            router: router,
            playerCoordinator: playerCoordinator
        ))
        .onChange(of: canHostPlayer) { _, canHost in
            if !canHost, playerCoordinator.target != nil {
                playerCoordinator.endPlayback()
            }
        }
        .preferredColorScheme(.dark)
        .tint(CinemaTheme.accent)
        .task {
            playerCoordinator.attach(router: router)
            #if os(iOS)
            let owner = downloadOwner
            let clients = clientCache
            session.beforeSignOut = { [weak session] in
                guard let session else { return }
                let client = session.currentSession.flatMap { clients.client(for: $0, session: session) }
                await owner.signOut(isSignedIn: session.currentSession != nil, client: client)
            }
            session.onSessionRejected = { Task { await owner.sessionRejected() } }
            #endif
            if case .loading = session.state {
                #if os(iOS)
                await session.bootstrap(viewerTimeout: offlineGate.launchViewerTimeout())
                #else
                await session.bootstrap()
                #endif
            }
        }
        .task(id: reachedServerKey) {
            #if os(iOS)
            guard !session.needsUpdate,
                  case .signedIn(let storedSession, let viewer) = session.state else { return }
            await downloadOwner.reachedServer(
                userID: viewer.user.id,
                canWatch: CinemaAccess.canWatch(viewer),
                client: clientCache.client(for: storedSession, session: session)
            )
            #endif
        }
        .task(id: fileChangeCheckKey) {
            #if os(iOS)
            await checkDownloadFiles()
            #endif
        }
        .task(id: healthMonitorKey) {
            guard scenePhase == .active, session.currentSession != nil else { return }
            await session.monitorServerHealth()
        }
    }

    #if os(iOS)
    // While the person is signed in, missing objects are confirmed as downloads report them,
    // and each time the app comes to the front every running or paused download's file is
    // compared with the server's.
    private func checkDownloadFiles() async {
        guard !session.needsUpdate,
              case .signedIn(_, let viewer) = session.state, CinemaAccess.canWatch(viewer),
              downloadOwner.isReady(for: viewer.user.id), let client = playerClient,
              let store = DownloadIndexStore(userID: viewer.user.id) else {
            fileChangeCheck = nil
            DownloadEngine.shared.onMissingObject = nil
            return
        }
        let check = FileChangeCheck(engine: .shared, store: store) { target in
            try await client.getPlaybackFile(target: target)
        }
        check.attach()
        fileChangeCheck = check
        if scenePhase == .active {
            await check.checkAll()
        }
    }
    #endif

    @ViewBuilder
    private var updateView: some View {
        #if os(iOS)
        if let offlineUserID {
            OfflineDownloadsView(
                userID: offlineUserID,
                session: session,
                isUpdateShown: true,
                router: router
            )
        } else {
            UpdateRequiredView(session: session)
        }
        #else
        UpdateRequiredView(session: session)
        #endif
    }

    private var loadingView: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()
            ProgressView()
                .tint(CinemaTheme.accent)
        }
    }
}

private struct CinemaMainShellView: View {
    let client: any CinemaLibraryClient
    let storedSession: StoredSession
    let viewer: ViewerInfo
    let session: LumaVaultSession
    @Bindable var router: CinemaRouter
    @State private var cardActions: CardActionsModel
    @Environment(\.scenePhase) private var scenePhase

    init(
        client: any CinemaLibraryClient,
        storedSession: StoredSession,
        viewer: ViewerInfo,
        session: LumaVaultSession,
        router: CinemaRouter
    ) {
        self.client = client
        self.storedSession = storedSession
        self.viewer = viewer
        self.session = session
        self.router = router
        _cardActions = State(initialValue: CardActionsModel(client: client, router: router))
    }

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
                DownloadsView(userID: viewer.user.id, client: client, router: router)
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
        .environment(cardActions)
        // My List can change on another device, so it is read again each time the app comes
        // to the front.
        .task(id: scenePhase) {
            if scenePhase == .active {
                await cardActions.loadMyList()
            }
        }
        .alert(
            cardActions.errorMessage ?? "",
            isPresented: Binding(
                get: { cardActions.errorMessage != nil },
                set: { if !$0 { cardActions.errorMessage = nil } }
            )
        ) {
            Button("OK", role: .cancel) {}
        }
        #if !os(tvOS)
        .sheet(isPresented: $router.isAccountPresented) {
            AccountSheetView(
                storedSession: storedSession,
                viewer: viewer,
                session: session
            )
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
            CinemaMovieDetailView(movieID: id, client: client, router: router, userID: viewer.user.id)
        case .series(let id):
            CinemaSeriesDetailView(seriesID: id, client: client, router: router, userID: viewer.user.id)
        }
    }
}

// Presents the player above the switch between the full app and the offline Downloads view,
// so playback survives the server going away and coming back.
private struct CinemaPlayerHost: ViewModifier {
    let client: (any CinemaLibraryClient)?
    let localSource: (any LocalPlaybackSource)?
    let isOnline: @MainActor () -> Bool
    @Bindable var router: CinemaRouter
    @Bindable var playerCoordinator: CinemaPlayerCoordinator

    func body(content: Content) -> some View {
        content
            .onChange(of: router.activePlayback) { _, nextTarget in
                if let nextTarget, router.isPlayerPresented {
                    playerCoordinator.start(target: nextTarget, fromBeginning: router.playsFromBeginning)
                }
            }
            .onChange(of: router.isPlayerPresented) { _, presented in
                if presented, let target = router.activePlayback {
                    playerCoordinator.start(target: target, fromBeginning: router.playsFromBeginning)
                }
            }
            #if os(iOS) || os(tvOS)
            .fullScreenCover(isPresented: $playerCoordinator.isFullScreenPresented) {
                player
            }
            #else
            .sheet(isPresented: $playerCoordinator.isFullScreenPresented) {
                player
            }
            #endif
    }

    @ViewBuilder
    private var player: some View {
        if let target = playerCoordinator.target, let client {
            CinemaPlayerView(
                target: target,
                client: client,
                coordinator: playerCoordinator,
                localSource: localSource,
                isOnline: isOnline,
                startFromBeginning: playerCoordinator.startsFromBeginning,
                onDismiss: { playerCoordinator.endPlayback() }
            )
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
