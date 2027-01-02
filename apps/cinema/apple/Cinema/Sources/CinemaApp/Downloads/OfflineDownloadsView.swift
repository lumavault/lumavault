#if os(iOS)
import CinemaCore
import LumaVaultApple
import SwiftUI

// Shown in place of the connection error and update screens when the device holds downloads.
// Offline, the full app comes back on its own once the health check reaches the server.
struct OfflineDownloadsView: View {
    let userID: String
    let session: LumaVaultSession
    let isUpdateShown: Bool
    @Bindable var router: CinemaRouter
    @State private var isTryingAgain = false
    @State private var isAccountMenuPresented = false
    @State private var isSwitchServerConfirmPresented = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(spacing: 0) {
            offlineBar
            NavigationStack {
                DownloadsView(userID: userID, router: router)
            }
            .id(userID)
        }
        .background(CinemaTheme.background.ignoresSafeArea())
        // An Account sheet open when the server dropped leaves the flag set, which would make
        // the next account tap change nothing.
        .onAppear { router.isAccountPresented = false }
        // The Downloads header's account button asks for the Account sheet, which needs the
        // server, so offline it opens the same choices as the overflow menu.
        .onChange(of: router.isAccountPresented) { _, presented in
            guard presented else { return }
            router.isAccountPresented = false
            isAccountMenuPresented = true
        }
        .confirmationDialog("Account", isPresented: $isAccountMenuPresented) {
            Button("Sign out") {
                Task { await session.signOut() }
            }
            Button("Switch server") {
                // Lets the account menu finish closing before the next dialog opens.
                Task { @MainActor in isSwitchServerConfirmPresented = true }
            }
            Button("Cancel", role: .cancel) {}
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

    private var offlineBar: some View {
        HStack(spacing: 12) {
            Image(systemName: isUpdateShown ? "arrow.down.circle" : "wifi.slash")
                .foregroundStyle(CinemaTheme.mutedForeground)
            Text(isUpdateShown ? "Update needed" : "You're offline")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(CinemaTheme.foreground)
            Spacer()
            if isUpdateShown {
                Button("Open TestFlight") {
                    openURL.openTestFlight()
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(CinemaTheme.accent)
            } else if isTryingAgain {
                ProgressView()
                    .controlSize(.small)
                    .tint(CinemaTheme.mutedForeground)
            } else {
                Button("Try again") {
                    Task {
                        isTryingAgain = true
                        await session.refreshViewer(timeout: OfflineGate.viewerTimeout)
                        isTryingAgain = false
                    }
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(CinemaTheme.accent)
            }
            Menu {
                Button("Sign out") {
                    Task { await session.signOut() }
                }
                Button("Switch server") {
                    isSwitchServerConfirmPresented = true
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.title3)
                    .foregroundStyle(CinemaTheme.foreground)
                    .frame(width: 36, height: 36)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .background(CinemaTheme.card)
    }
}
#endif
