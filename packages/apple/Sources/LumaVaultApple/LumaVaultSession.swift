import Connect
import Foundation
import LumaVaultSDK
import Observation

#if canImport(UIKit)
import UIKit
#endif

public struct ServerEndpoint: Equatable, Sendable {
    public let apiURL: URL
    public let portalURL: URL
    public let needsSetup: Bool

    public init(apiURL: URL, portalURL: URL, needsSetup: Bool) {
        self.apiURL = apiURL
        self.portalURL = portalURL
        self.needsSetup = needsSetup
    }
}

public struct ViewerInfo: Equatable, Sendable {
    public let user: Lumavault_Iam_V1_User
    public let household: Lumavault_Iam_V1_Household?
    public let role: Lumavault_Iam_V1_Role

    public init(
        user: Lumavault_Iam_V1_User,
        household: Lumavault_Iam_V1_Household?,
        role: Lumavault_Iam_V1_Role
    ) {
        self.user = user
        self.household = household
        self.role = role
    }

    // Mirrors apps/api/src/guards.ts requireApp: household enabled_apps by default, with an
    // opt-in flag for shared-library apps like Cinema that allow household-less Super-Admins.
    public func hasAccess(
        to app: Lumavault_Iam_V1_App,
        allowSuperAdminWithoutHousehold: Bool = false
    ) -> Bool {
        if let household, household.allowance.enabledApps.contains(app) {
            return true
        }
        return allowSuperAdminWithoutHousehold && user.isSuperAdmin
    }
}

public enum AuthState: Equatable, Sendable {
    case loading
    case needsServer
    case needsSetup(ServerEndpoint)
    case signedOut(ServerEndpoint)
    case signingIn(ServerEndpoint, code: String)
    case connectionError(StoredSession, message: String)
    case signedIn(StoredSession, ViewerInfo)
}

public struct AppleAppDescriptor: Equatable, Sendable {
    public let slug: String
    public let callbackScheme: String
    public let defaultDeviceName: String

    public init(slug: String, callbackScheme: String, defaultDeviceName: String) {
        self.slug = slug
        self.callbackScheme = callbackScheme
        self.defaultDeviceName = defaultDeviceName
    }

    public static let cinema = AppleAppDescriptor(
        slug: "cinema",
        callbackScheme: "lumavault-cinema",
        defaultDeviceName: currentDeviceName()
    )

    public static func currentDeviceName() -> String {
        #if os(tvOS)
        return "Apple TV"
        #elseif canImport(UIKit)
        return "iPhone or iPad"
        #else
        return Host.current().localizedName ?? "Mac"
        #endif
    }
}

@Observable
@MainActor
public final class LumaVaultSession {
    public private(set) var state: AuthState = .loading
    public private(set) var errorMessage: String?
    public private(set) var isWorking = false
    // True once the server says it no longer supports this version of the app. Stays true while
    // the server is unreachable, since only an answer can change it.
    public private(set) var needsUpdate = false
    public private(set) var pendingPairingPollInterval: TimeInterval = 5

    // Runs at Sign out and Switch server while the token still works, so an app can send
    // what it owes the server and delete what belongs to the person first.
    @ObservationIgnored public var beforeSignOut: (@MainActor () async -> Void)?
    // Told when the server rejects the session, which is not a sign-out: an app keeps the
    // person's data, since the same person may sign in again.
    @ObservationIgnored public var onSessionRejected: (@MainActor () -> Void)?

    private let app: AppleAppDescriptor
    private let appVersion: AppVersion?
    private let store: any SessionStore
    private let clientFactory: APIClientFactory
    private let webAuthPresenter: any PortalWebAuthPresenter
    private let sessionConfiguration: URLSessionConfiguration?
    private let pairingCoordinator: PairingCoordinator
    private let tokenBox = BearerTokenBox()
    private let clock: @Sendable () -> Date

    public init(
        app: AppleAppDescriptor,
        appVersion: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
        store: any SessionStore = KeychainSessionStore(),
        reinstallGuard: ReinstallGuard = ReinstallGuard(),
        defaults: UserDefaults = .standard,
        sessionConfiguration: URLSessionConfiguration? = nil,
        webAuthPresenter: (any PortalWebAuthPresenter)? = nil,
        clock: @escaping @Sendable () -> Date = { Date() }
    ) {
        reinstallGuard.clearIfFreshInstall(store: store, defaults: defaults)
        self.app = app
        self.appVersion = appVersion.flatMap { AppVersion($0) }
        self.store = store
        self.sessionConfiguration = sessionConfiguration
        self.clientFactory = APIClientFactory(sessionConfiguration: sessionConfiguration)
        #if os(tvOS)
        self.webAuthPresenter = webAuthPresenter ?? NoOpPortalWebAuthPresenter()
        #else
        self.webAuthPresenter = webAuthPresenter ?? ASWebAuthSessionPresenter()
        #endif
        self.clock = clock
        self.pairingCoordinator = PairingCoordinator(
            store: store,
            clientFactory: self.clientFactory,
            clock: clock
        )
    }

    public var currentSession: StoredSession? {
        switch state {
        case .signedIn(let session, _), .connectionError(let session, _):
            return session
        default:
            return nil
        }
    }

    public var currentViewer: ViewerInfo? {
        if case .signedIn(_, let viewer) = state {
            return viewer
        }
        return nil
    }

    public var currentServer: ServerEndpoint? {
        switch state {
        case .needsSetup(let server), .signedOut(let server), .signingIn(let server, _):
            return server
        case .signedIn(let session, _), .connectionError(let session, _):
            return ServerEndpoint(apiURL: session.apiURL, portalURL: session.portalURL, needsSetup: false)
        case .loading, .needsServer:
            return nil
        }
    }

    public func makeCinemaClient() -> Lumavault_Cinema_V1_CinemaServiceClientInterface? {
        guard let session = currentSession else {
            return nil
        }
        return clientFactory.makeCinemaClient(
            apiURL: session.apiURL,
            tokenBox: tokenBox,
            onUnauthenticated: { [weak self] rejectedToken in
                Task { @MainActor in
                    self?.handleUnauthenticated(rejectedToken: rejectedToken)
                }
            }
        )
    }

    public func makeIamClient(for apiURL: URL) -> Lumavault_Iam_V1_IamServiceClientInterface {
        clientFactory.makeIamClient(
            apiURL: apiURL,
            tokenBox: tokenBox,
            onUnauthenticated: { [weak self] rejectedToken in
                Task { @MainActor in
                    self?.handleUnauthenticated(rejectedToken: rejectedToken)
                }
            }
        )
    }

    // A viewerTimeout stops waiting for the server's answer and shows the connection error
    // instead. Nil waits as long as the request takes.
    public func bootstrap(viewerTimeout: Duration? = nil) async {
        errorMessage = nil
        if let saved = try? store.loadSession() {
            tokenBox.set(saved.sessionToken)
            await loadViewer(for: saved, timeout: viewerTimeout)
            return
        }

        if let pending = try? store.loadPendingPairing(), !pending.isExpired(now: clock()) {
            let endpoint = ServerEndpoint(
                apiURL: pending.apiURL,
                portalURL: pending.portalURL,
                needsSetup: false
            )
            pendingPairingPollInterval = pending.pollIntervalSeconds
            state = .signingIn(endpoint, code: pending.code)
            await pollPendingPairing()
            return
        }

        try? store.clearPendingPairing()
        state = .needsServer
    }

    public func connect(serverAddress rawAddress: String) async {
        errorMessage = nil
        isWorking = true
        defer { isWorking = false }

        do {
            let apiURL = try ServerAddress.normalizeAPIURL(rawAddress)
            async let health = checkHealth(apiURL: apiURL)
            let iam = clientFactory.makeIamClient(apiURL: apiURL)
            let response = await iam.getSetupStatus(
                request: Lumavault_Iam_V1_GetSetupStatusRequest(),
                headers: [:]
            )
            // Read even when the call failed, since an old app may not understand the reply.
            updateNeedsUpdate(from: await health)
            let status = try response.result.get()
            let portalURL = try ServerAddress.validatePortalURL(status.portalURL)
            let endpoint = ServerEndpoint(
                apiURL: apiURL,
                portalURL: portalURL,
                needsSetup: status.needsSetup
            )
            state = status.needsSetup ? .needsSetup(endpoint) : .signedOut(endpoint)
        } catch let error as ServerAddressError {
            errorMessage = error.errorDescription
        } catch let error as ConnectError {
            errorMessage = UserFacingError.message(
                for: error,
                fallback: "Could not reach that server. Make sure it is running and check the address."
            )
        } catch {
            errorMessage = UserFacingError.message(
                for: error,
                fallback: "Could not reach that server. Make sure it is running and check the address."
            )
        }
    }

    public func signInWithPortal(deviceName: String? = nil) async {
        guard let server = currentServer, !server.needsSetup else {
            return
        }
        errorMessage = nil
        isWorking = true
        defer { isWorking = false }

        do {
            let name = deviceName ?? resolveDeviceName()
            let pending = try await pairingCoordinator.startPairing(
                apiURL: server.apiURL,
                portalURL: server.portalURL,
                deviceName: name
            )
            pendingPairingPollInterval = pending.pollIntervalSeconds
            state = .signingIn(server, code: pending.code)

            guard let portalURL = ServerAddress.portalPairingURL(
                portalURL: server.portalURL,
                code: pending.code,
                appSlug: app.slug
            ) else {
                throw ServerAddressError.invalidPortalURL
            }

            let outcome = try await webAuthPresenter.start(
                url: portalURL,
                callbackScheme: app.callbackScheme
            )

            switch outcome {
            case .callback:
                await pollPendingPairing()
            case .cancelled:
                // User may have switched to Mail and Safari for a magic link, so check once before reverting.
                await pollPendingPairing()
            }
        } catch let error as ConnectError {
            errorMessage = UserFacingError.message(
                for: error,
                fallback: "Could not start sign-in. Make sure the server is running and try again."
            )
            state = .signedOut(server)
        } catch {
            errorMessage = UserFacingError.message(
                for: error,
                fallback: "Could not open Portal sign-in."
            )
            state = .signedOut(server)
        }
    }

    // Starts code-based device pairing without launching a browser sheet, for Apple TV and other
    // devices where the user approves the 6-digit code from another device in Portal.
    public func startDevicePairing(deviceName: String? = nil) async {
        guard let server = currentServer, !server.needsSetup else {
            return
        }
        errorMessage = nil
        isWorking = true
        defer { isWorking = false }

        do {
            let name = deviceName ?? resolveDeviceName()
            let pending = try await pairingCoordinator.startPairing(
                apiURL: server.apiURL,
                portalURL: server.portalURL,
                deviceName: name
            )
            pendingPairingPollInterval = pending.pollIntervalSeconds
            state = .signingIn(server, code: pending.code)
        } catch let error as ConnectError {
            errorMessage = UserFacingError.message(
                for: error,
                fallback: "Could not start pairing. Make sure the server is running and try again."
            )
            state = .signedOut(server)
        } catch {
            errorMessage = UserFacingError.message(
                for: error,
                fallback: "Could not start pairing."
            )
            state = .signedOut(server)
        }
    }

    public func cancelDevicePairing() async {
        errorMessage = nil
        await pairingCoordinator.clearPending()
        if case .signingIn(let server, _) = state {
            state = .signedOut(server)
        }
    }

    public func handleOpenURL(_ url: URL) async {
        guard url.scheme?.lowercased() == app.callbackScheme.lowercased() else {
            return
        }
        webAuthPresenter.cancelActiveSession()
        await pollPendingPairing()
    }

    public func handleSceneActive() async {
        async let versionCheck: Void = checkAppVersion()
        await resumePendingPairing()
        await versionCheck
    }

    private func checkAppVersion() async {
        guard let apiURL = currentServer?.apiURL else {
            return
        }
        let health = await checkHealth(apiURL: apiURL)
        // A server switch while this call waited makes its answer stale.
        guard currentServer?.apiURL == apiURL else {
            return
        }
        updateNeedsUpdate(from: health)
    }

    private func checkHealth(apiURL: URL, timeout: TimeInterval = 4.0) async -> ServerHealthStatus {
        await AppleHTTP.checkHealth(
            apiURL: apiURL,
            sessionConfiguration: sessionConfiguration,
            timeout: timeout
        )
    }

    private func updateNeedsUpdate(from health: ServerHealthStatus) {
        guard case .healthy(let oldest) = health else {
            return
        }
        // A missing or unreadable version on either side counts as supported.
        guard let appVersion, let oldest = oldest.flatMap({ AppVersion($0) }) else {
            needsUpdate = false
            return
        }
        needsUpdate = appVersion < oldest
    }

    private func resumePendingPairing() async {
        guard let pending = try? store.loadPendingPairing() else {
            return
        }
        if pending.isExpired(now: clock()) {
            await pairingCoordinator.clearPending()
            if case .signingIn(let server, _) = state {
                state = .signedOut(server)
            }
            return
        }
        await pollPendingPairing()
    }

    public func pollPendingPairing() async {
        do {
            let outcome = try await pairingCoordinator.pollOnce()
            switch outcome {
            case .approved(let session):
                tokenBox.set(session.sessionToken)
                await loadViewer(for: session)
            case .pending:
                break
            case .expired:
                if case .signingIn(let server, _) = state {
                    errorMessage = "Sign-in expired. Try again."
                    state = .signedOut(server)
                }
            case .noPendingPairing:
                if case .signingIn(let server, _) = state {
                    state = .signedOut(server)
                }
            }
        } catch let error as ConnectError {
            errorMessage = UserFacingError.message(
                for: error,
                fallback: "Could not finish sign-in. Make sure the server is running and try again."
            )
        } catch {
            errorMessage = UserFacingError.message(
                for: error,
                fallback: "Could not finish sign-in."
            )
        }
    }

    public func refreshViewer(timeout: Duration? = nil) async {
        guard let session = currentSession else {
            return
        }
        await loadViewer(for: session, timeout: timeout)
    }

    // Polls GET /healthz while foregrounded so the app moves to the connectionError screen when
    // the server goes offline and recovers automatically once it comes back. The same reply says
    // whether this version of the app is still supported.
    public func monitorServerHealth(
        interval: Duration = .seconds(5),
        retryDelay: Duration = .milliseconds(1500),
        timeout: TimeInterval = 4.0
    ) async {
        while !Task.isCancelled {
            try? await Task.sleep(for: interval)
            guard !Task.isCancelled, let session = currentSession else {
                return
            }

            let status = await checkHealth(apiURL: session.apiURL, timeout: timeout)
            guard !Task.isCancelled else { return }
            if currentSession == session {
                updateNeedsUpdate(from: status)
            }

            switch (state, status) {
            case (.signedIn(let activeSession, _), .unhealthy):
                guard activeSession == session else { continue }
                // Re-verify once before interrupting playback or browsing on a momentary blip.
                try? await Task.sleep(for: retryDelay)
                guard !Task.isCancelled else { return }
                let confirmed = await checkHealth(apiURL: activeSession.apiURL, timeout: timeout)
                guard !Task.isCancelled else { return }
                if case .unhealthy(let message) = confirmed,
                   case .signedIn(let stillActive, _) = state,
                   stillActive == activeSession {
                    errorMessage = message
                    state = .connectionError(stillActive, message: message)
                }

            case (.connectionError(let failedSession, _), .healthy):
                guard failedSession == session else { continue }
                await loadViewer(for: failedSession)

            case (.connectionError(let failedSession, let currentMessage), .unhealthy(let message)):
                if failedSession == session && currentMessage != message {
                    errorMessage = message
                    state = .connectionError(failedSession, message: message)
                }

            default:
                break
            }
        }
    }

    public func signOut() async {
        errorMessage = nil
        webAuthPresenter.cancelActiveSession()
        await pairingCoordinator.clearPending()

        let previousSession = currentSession
        let previousServer = currentServer
        await beforeSignOut?()
        tokenBox.set(nil)
        try? store.clearSession()

        if let previousSession {
            await AppleHTTP.revokeBearerSession(
                apiURL: previousSession.apiURL,
                token: previousSession.sessionToken,
                sessionConfiguration: sessionConfiguration
            )
        }

        if let previousServer {
            state = .signedOut(previousServer)
        } else {
            state = .needsServer
        }
    }

    public func switchServer() async {
        errorMessage = nil
        webAuthPresenter.cancelActiveSession()
        await pairingCoordinator.clearPending()

        let previousSession = currentSession
        await beforeSignOut?()
        tokenBox.set(nil)
        try? store.clearAll()

        if let previousSession {
            await AppleHTTP.revokeBearerSession(
                apiURL: previousSession.apiURL,
                token: previousSession.sessionToken,
                sessionConfiguration: sessionConfiguration
            )
        }

        // Last, so the full app never shows while the old session is being revoked.
        needsUpdate = false
        state = .needsServer
    }

    public func handleUnauthenticated(rejectedToken: String) {
        guard tokenBox.clearIfMatching(rejectedToken) else {
            return
        }
        let server = currentServer
        try? store.clearSession()
        if let server {
            state = .signedOut(server)
        } else {
            state = .needsServer
        }
        errorMessage = "Your session expired. Sign in again."
        onSessionRejected?()
    }

    private static let unreachableMessage =
        "Could not reach the server. Make sure it is running and check the address."

    private func loadViewer(for session: StoredSession, timeout: Duration? = nil) async {
        // Asked alongside the viewer, so an unsupported app shows the update screen first.
        async let health = checkHealth(
            apiURL: session.apiURL,
            timeout: timeout.map { min($0 / .seconds(1), 4.0) } ?? 4.0
        )
        let iam = makeIamClient(for: session.apiURL)
        let response: ResponseMessage<Lumavault_Iam_V1_GetViewerResponse>?
        if let timeout {
            response = await Self.getViewer(iam, timeout: timeout)
        } else {
            response = await iam.getViewer(request: Lumavault_Iam_V1_GetViewerRequest(), headers: [:])
        }
        let healthStatus = await health
        // A sign-out or server switch while these calls waited makes their answers stale.
        guard tokenBox.current() == session.sessionToken else {
            return
        }
        updateNeedsUpdate(from: healthStatus)
        guard let response else {
            // No answer is no proof of failure, so a sign-in the health monitor made meanwhile stays.
            if case .signedIn(let current, _) = state, current == session {
                return
            }
            errorMessage = Self.unreachableMessage
            state = .connectionError(session, message: Self.unreachableMessage)
            return
        }
        switch response.result {
        case .success(let body):
            let viewer = ViewerInfo(
                user: body.user,
                household: body.hasHousehold ? body.household : nil,
                role: body.role
            )
            state = .signedIn(session, viewer)
            errorMessage = nil
        case .failure(let error):
            if error.code == .unauthenticated {
                handleUnauthenticated(rejectedToken: session.sessionToken)
            } else {
                let message = UserFacingError.message(
                    for: error,
                    fallback: Self.unreachableMessage
                )
                errorMessage = message
                state = .connectionError(session, message: message)
            }
        }
    }

    // Nil when the timeout passes first. The request is cancelled then, and a late answer is
    // dropped; the health monitor picks the server up again once it answers.
    private static func getViewer(
        _ iam: Lumavault_Iam_V1_IamServiceClientInterface,
        timeout: Duration
    ) async -> ResponseMessage<Lumavault_Iam_V1_GetViewerResponse>? {
        let call = Task {
            await iam.getViewer(request: Lumavault_Iam_V1_GetViewerRequest(), headers: [:])
        }
        let first = FirstResult<ResponseMessage<Lumavault_Iam_V1_GetViewerResponse>?>()
        return await withCheckedContinuation { continuation in
            first.set(continuation)
            let timer = Task {
                try? await Task.sleep(for: timeout)
                if first.resume(with: nil) {
                    call.cancel()
                }
            }
            Task {
                let response = await call.value
                if first.resume(with: response) {
                    timer.cancel()
                }
            }
        }
    }

    private func resolveDeviceName() -> String {
        #if canImport(UIKit)
        return UIDevice.current.name
        #else
        return app.defaultDeviceName
        #endif
    }
}

// Resumes a continuation with whichever of two racing results arrives first.
private final class FirstResult<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Value, Never>?

    func set(_ continuation: CheckedContinuation<Value, Never>) {
        lock.withLock { self.continuation = continuation }
    }

    @discardableResult
    func resume(with value: Value) -> Bool {
        let pending = lock.withLock { () -> CheckedContinuation<Value, Never>? in
            defer { continuation = nil }
            return continuation
        }
        pending?.resume(returning: value)
        return pending != nil
    }
}
