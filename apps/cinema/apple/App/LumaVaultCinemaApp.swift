import CinemaApp
import LumaVaultApple
import SwiftUI
#if os(iOS)
import CinemaCore
import UIKit
#endif

@main
struct LumaVaultCinemaApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(CinemaAppDelegate.self) private var appDelegate
    #endif
    @State private var session = LumaVaultSession(app: .cinema)
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            CinemaRootView(session: session)
                .onOpenURL { url in
                    Task {
                        await session.handleOpenURL(url)
                    }
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active {
                        Task {
                            await session.handleSceneActive()
                            #if os(iOS)
                            // Downloads waiting after a passing failure retry once the server answers.
                            if !session.needsUpdate, case .signedIn = session.state {
                                await DownloadEngine.shared.retryWaiting()
                            }
                            #endif
                        }
                    }
                }
        }
    }
}

#if os(iOS)
// Reconnects to the background download sessions at every launch, including the
// background launches iOS makes to deliver download events.
final class CinemaAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        Task { await DownloadEngine.shared.launch() }
        return true
    }

    func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        DownloadEngine.handleBackgroundEvents(identifier: identifier, completion: completionHandler)
    }
}
#endif
