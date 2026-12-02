import CinemaApp
import LumaVaultApple
import SwiftUI

@main
struct LumaVaultCinemaApp: App {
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
                        }
                    }
                }
        }
    }
}
