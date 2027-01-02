import CinemaCore
import LumaVaultApple
import SwiftUI

// Shown when the server no longer supports this version of the app and the device holds no
// downloads to play.
struct UpdateRequiredView: View {
    let session: LumaVaultSession
    @State private var isSwitchServerConfirmPresented = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        AuthCardContainer(
            icon: "arrow.down.circle",
            title: "Update needed",
            subtitle: "This version of LumaVault Cinema is too old for your server. Update the app to keep watching."
        ) {
            VStack(spacing: 14) {
                #if os(iOS)
                Button {
                    openURL.openTestFlight()
                } label: {
                    Text("Open TestFlight")
                        .frame(maxWidth: .infinity)
                }
                .cinemaPrimaryButton()
                #endif

                if session.currentSession != nil {
                    Button {
                        Task { await session.signOut() }
                    } label: {
                        Text("Sign out")
                            .frame(maxWidth: .infinity)
                    }
                    .cinemaSecondaryButton()
                }

                Button("Switch server") {
                    // Before sign-in there is nothing to be signed out of, so nothing to confirm.
                    if session.currentSession == nil {
                        Task { await session.switchServer() }
                    } else {
                        isSwitchServerConfirmPresented = true
                    }
                }
                .cinemaTertiaryButton()
                .padding(.top, 4)
            }
        }
        .confirmationDialog(
            "Switch server?",
            isPresented: $isSwitchServerConfirmPresented,
            titleVisibility: .visible
        ) {
            Button("Switch server", role: .destructive) {
                Task { await session.switchServer() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("You will be signed out of this server and asked to enter a new server address.")
        }
    }
}

#if os(iOS)
extension OpenURLAction {
    // Opens the TestFlight app, or its App Store page when it is not installed.
    @MainActor
    func openTestFlight() {
        callAsFunction(URL(string: "itms-beta://")!) { accepted in
            if !accepted {
                callAsFunction(URL(string: "https://apps.apple.com/app/testflight/id899247664")!)
            }
        }
    }
}
#endif
