#if !os(tvOS)
import AuthenticationServices
#endif
import Foundation

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

public enum WebAuthOutcome: Equatable, Sendable {
    case callback(URL)
    case cancelled
}

@MainActor
public protocol PortalWebAuthPresenter: AnyObject {
    func start(url: URL, callbackScheme: String) async throws -> WebAuthOutcome
    func cancelActiveSession()
}

// Fallback presenter for platforms without a system browser (such as tvOS), where sign-in uses
// code-based device pairing instead of an interactive Safari sheet.
@MainActor
public final class NoOpPortalWebAuthPresenter: PortalWebAuthPresenter {
    public init() {}

    public func start(url: URL, callbackScheme: String) async throws -> WebAuthOutcome {
        .cancelled
    }

    public func cancelActiveSession() {}
}

#if !os(tvOS)
// Presents Apple's system Safari sign-in sheet so WebAuthn passkeys and iCloud Keychain
// autofill work on any self-hosted LumaVault domain without per-domain entitlements.
@MainActor
public final class ASWebAuthSessionPresenter: NSObject, PortalWebAuthPresenter {
    private var activeSession: ASWebAuthenticationSession?
    private var activeContinuation: CheckedContinuation<WebAuthOutcome, Error>?

    public override init() {
        super.init()
    }

    public func start(url: URL, callbackScheme: String) async throws -> WebAuthOutcome {
        cancelActiveSession()

        return try await withCheckedThrowingContinuation { continuation in
            self.activeContinuation = continuation
            let session = ASWebAuthenticationSession(
                url: url,
                callbackURLScheme: callbackScheme
            ) { [weak self] callbackURL, error in
                Task { @MainActor in
                    self?.finish(callbackURL: callbackURL, error: error)
                }
            }
            session.presentationContextProvider = self
            // Shared Safari session lets users reuse existing Portal logins and iCloud Keychain passkeys.
            session.prefersEphemeralWebBrowserSession = false
            self.activeSession = session
            if !session.start() {
                self.finish(callbackURL: nil, error: ASWebAuthenticationSessionError(.presentationContextInvalid))
            }
        }
    }

    public func cancelActiveSession() {
        let session = activeSession
        activeSession = nil
        session?.cancel()
        if let continuation = activeContinuation {
            activeContinuation = nil
            continuation.resume(returning: .cancelled)
        }
    }

    private func finish(callbackURL: URL?, error: Error?) {
        activeSession = nil
        guard let continuation = activeContinuation else {
            return
        }
        activeContinuation = nil

        if let callbackURL {
            continuation.resume(returning: .callback(callbackURL))
            return
        }
        if let authError = error as? ASWebAuthenticationSessionError,
           authError.code == .canceledLogin {
            continuation.resume(returning: .cancelled)
            return
        }
        if let error {
            continuation.resume(throwing: error)
            return
        }
        continuation.resume(returning: .cancelled)
    }
}

extension ASWebAuthSessionPresenter: ASWebAuthenticationPresentationContextProviding {
    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        #if canImport(UIKit)
        let scenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
        if let keyWindow = scenes.flatMap(\.windows).first(where: \.isKeyWindow) {
            return keyWindow
        }
        if let firstWindow = scenes.flatMap(\.windows).first {
            return firstWindow
        }
        return ASPresentationAnchor()
        #elseif canImport(AppKit)
        return NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first ?? ASPresentationAnchor()
        #endif
    }
}
#endif
