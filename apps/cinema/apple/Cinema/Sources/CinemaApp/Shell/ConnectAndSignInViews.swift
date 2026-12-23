import CinemaCore
import LumaVaultApple
import SwiftUI

struct ConnectServerView: View {
    let session: LumaVaultSession
    @State private var serverInput = ""
    @FocusState private var isFieldFocused: Bool

    var body: some View {
        AuthCardContainer(
            icon: "film.stack",
            title: "LumaVault Cinema",
            subtitle: "Enter your LumaVault server domain or address to get started."
        ) {
            VStack(alignment: .leading, spacing: 14) {
                TextField("example.com or 192.168.1.50:4000", text: $serverInput)
                    #if !os(tvOS)
                    .textFieldStyle(.plain)
                    .padding(14)
                    .background(CinemaTheme.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(CinemaTheme.border, lineWidth: 1)
                    )
                    .foregroundStyle(CinemaTheme.foreground)
                    #endif
                    .autocorrectionDisabled()
                    #if os(iOS) || os(tvOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    .submitLabel(.continue)
                    #endif
                    .focused($isFieldFocused)
                    .onSubmit {
                        submit()
                    }

                if let error = session.errorMessage {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(Color.red.opacity(0.92))
                }

                Button(action: submit) {
                    HStack(spacing: 8) {
                        if session.isWorking {
                            ProgressView()
                                .tint(CinemaTheme.accentForeground)
                        }
                        Text(session.isWorking ? "Connecting..." : "Continue")
                    }
                    .frame(maxWidth: .infinity)
                }
                .cinemaPrimaryButton()
                .disabled(session.isWorking || serverInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .onAppear {
            isFieldFocused = true
        }
    }

    private func submit() {
        guard !session.isWorking else { return }
        let input = serverInput
        Task {
            await session.connect(serverAddress: input)
        }
    }
}

struct NeedsSetupView: View {
    let server: ServerEndpoint
    let session: LumaVaultSession
    @Environment(\.openURL) private var openURL

    var body: some View {
        AuthCardContainer(
            icon: "wrench.and.screwdriver",
            title: "Finish server setup",
            subtitle: "This LumaVault server has not completed first-time setup yet. Open the Portal to create the admin account and household."
        ) {
            VStack(spacing: 12) {
                #if os(tvOS)
                VStack(spacing: 14) {
                    QRCodeImageView(content: server.portalURL.absoluteString)
                        .frame(width: 180, height: 180)
                        .padding(12)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    Text(server.portalURL.absoluteString)
                        .font(.callout.monospaced())
                        .foregroundStyle(CinemaTheme.accent)
                        .multilineTextAlignment(.center)
                }
                .padding(.bottom, 8)
                #else
                Button {
                    openURL(server.portalURL)
                } label: {
                    Text("Open LumaVault Portal")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(CinemaPrimaryButtonStyle())
                #endif

                Button {
                    Task {
                        await session.connect(serverAddress: server.apiURL.absoluteString)
                    }
                } label: {
                    Text(session.isWorking ? "Checking..." : "Check again")
                        .frame(maxWidth: .infinity)
                }
                .cinemaSecondaryButton()
                .disabled(session.isWorking)

                Button("Use a different server") {
                    Task { await session.switchServer() }
                }
                .cinemaTertiaryButton()
                .padding(.top, 4)
            }
        }
    }
}

struct SignInView: View {
    let server: ServerEndpoint
    let pendingCode: String?
    let session: LumaVaultSession

    var body: some View {
        #if os(tvOS)
        TVSignInView(server: server, pendingCode: pendingCode, session: session)
        #else
        AuthCardContainer(
            icon: "person.badge.key",
            title: "Sign in to Cinema",
            subtitle: "Sign in through your LumaVault Portal using a passkey, magic link, or password."
        ) {
            VStack(spacing: 14) {
                HStack {
                    Image(systemName: "server.rack")
                        .foregroundStyle(CinemaTheme.accent)
                    Text(server.apiURL.host ?? server.apiURL.absoluteString)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(CinemaTheme.foreground)
                        .lineLimit(1)
                    Spacer()
                }
                .padding(12)
                .background(CinemaTheme.elevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                if let pendingCode {
                    VStack(spacing: 6) {
                        Text("Waiting for Portal approval")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(CinemaTheme.foreground)
                        Text("Code: \(pendingCode)")
                            .font(.title3.monospaced().weight(.bold))
                            .foregroundStyle(CinemaTheme.accent)
                        Text("If you used a magic link in Mail, approve it in Safari and return here.")
                            .font(.caption)
                            .foregroundStyle(CinemaTheme.mutedForeground)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(14)
                    .background(CinemaTheme.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                if let error = session.errorMessage {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(Color.red.opacity(0.92))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                Button {
                    Task { await session.signInWithPortal() }
                } label: {
                    HStack(spacing: 8) {
                        if session.isWorking {
                            ProgressView()
                                .tint(CinemaTheme.accentForeground)
                        }
                        Text(pendingCode == nil ? "Sign in with Portal" : "Open Portal again")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(CinemaPrimaryButtonStyle())
                .disabled(session.isWorking)

                if pendingCode != nil {
                    Button {
                        Task { await session.pollPendingPairing() }
                    } label: {
                        Text("Check sign-in status")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(CinemaSecondaryButtonStyle())
                    .disabled(session.isWorking)
                }

                Button("Change server") {
                    Task { await session.switchServer() }
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(CinemaTheme.mutedForeground)
                .padding(.top, 4)
            }
        }
        #endif
    }
}

struct ConnectionErrorView: View {
    let message: String
    let session: LumaVaultSession
    @State private var isSwitchServerConfirmPresented = false

    var body: some View {
        AuthCardContainer(
            icon: "wifi.exclamationmark",
            title: "Could not reach server",
            subtitle: message
        ) {
            VStack(spacing: 14) {
                Button {
                    Task { await session.refreshViewer() }
                } label: {
                    Text("Try again")
                        .frame(maxWidth: .infinity)
                }
                .cinemaPrimaryButton()

                Button {
                    Task { await session.signOut() }
                } label: {
                    Text("Sign out")
                        .frame(maxWidth: .infinity)
                }
                .cinemaSecondaryButton()

                Button("Switch server") {
                    isSwitchServerConfirmPresented = true
                }
                .cinemaTertiaryButton()
                .padding(.top, 4)

                HStack(spacing: 8) {
                    ProgressView()
                        #if !os(tvOS)
                        .controlSize(.small)
                        #endif
                        .tint(CinemaTheme.mutedForeground)
                    Text("Checking server automatically...")
                        .font(.caption)
                        .foregroundStyle(CinemaTheme.mutedForeground)
                }
                .padding(.top, 6)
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

struct CinemaNotEnabledView: View {
    let viewer: ViewerInfo
    let session: LumaVaultSession

    var body: some View {
        AuthCardContainer(
            icon: "film",
            title: "Cinema is not turned on",
            subtitle: notEnabledDescription
        ) {
            VStack(spacing: 12) {
                Button {
                    Task { await session.refreshViewer() }
                } label: {
                    Text("Check again")
                        .frame(maxWidth: .infinity)
                }
                .cinemaPrimaryButton()

                Button {
                    Task { await session.signOut() }
                } label: {
                    Text("Sign out")
                        .frame(maxWidth: .infinity)
                }
                .cinemaSecondaryButton()
            }
        }
    }

    private var notEnabledDescription: String {
        if let household = viewer.household {
            return "Cinema is not enabled for \(household.name). Ask your server administrator to enable Cinema for your household."
        }
        return "You are not in a household with Cinema enabled. Ask your server administrator for access."
    }
}

struct AccountSheetView: View {
    let storedSession: StoredSession
    let viewer: ViewerInfo
    let session: LumaVaultSession
    @Environment(\.dismiss) private var dismiss
    @State private var isSwitchServerConfirmPresented = false

    private var serverHost: String {
        storedSession.apiURL.host ?? storedSession.apiURL.absoluteString
    }

    var body: some View {
        NavigationStack {
            List {
                Section("Account") {
                    LabeledContent("Name", value: viewer.user.name.isEmpty ? "Viewer" : viewer.user.name)
                    LabeledContent("Email", value: viewer.user.email)
                    if let household = viewer.household {
                        LabeledContent("Household", value: household.name)
                    }
                }
                .listRowBackground(CinemaTheme.card)

                Section("Server") {
                    LabeledContent("Address", value: serverHost)
                }
                .listRowBackground(CinemaTheme.card)

                #if os(iOS)
                StreamingSettingsSection(quality: .shared)
                DownloadSettingsSection(engine: .shared)
                #endif

                Section {
                    Button("Sign out", role: .destructive) {
                        dismiss()
                        Task { await session.signOut() }
                    }
                    Button("Switch server", role: .destructive) {
                        isSwitchServerConfirmPresented = true
                    }
                }
                .listRowBackground(CinemaTheme.card)
            }
            #if !os(tvOS)
            .scrollContentBackground(.hidden)
            #endif
            .background(CinemaTheme.background)
            .confirmationDialog(
                "Switch server?",
                isPresented: $isSwitchServerConfirmPresented,
                titleVisibility: .visible
            ) {
                Button("Switch server", role: .destructive) {
                    dismiss()
                    Task { await session.switchServer() }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("You will be signed out of \(serverHost) and asked to connect to another server.")
            }
            .navigationTitle("Account")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .preferredColorScheme(.dark)
    }
}

#if os(iOS)
private struct StreamingSettingsSection: View {
    @Bindable var quality: QualityCapSetting

    var body: some View {
        Section {
            Picker("Streaming quality", selection: $quality.cap) {
                ForEach(QualityCap.allCases, id: \.self) { cap in
                    Text(cap.label).tag(cap)
                }
            }
        } header: {
            Text("Streaming")
        } footer: {
            Text("The highest quality to stream on this device. Auto adjusts to your connection. Downloads are not affected.")
        }
        .listRowBackground(CinemaTheme.card)
    }
}

// Download over cellular, kept per device. Flipping it moves running downloads over.
private struct DownloadSettingsSection: View {
    let engine: DownloadEngine

    var body: some View {
        Section {
            Toggle("Download over cellular", isOn: Binding(
                get: { engine.allowsCellular },
                set: { allowed in Task { await engine.setAllowsCellular(allowed) } }
            ))
        } header: {
            Text("Downloads")
        } footer: {
            Text("When off, downloads wait for Wi-Fi. Personal Hotspot and Low Data Mode count as cellular.")
        }
        .listRowBackground(CinemaTheme.card)
    }
}
#endif

private struct AuthCardContainer<Content: View>: View {
    let icon: String
    let title: String
    let subtitle: String
    @ViewBuilder let content: Content

    var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 24) {
                    VStack(spacing: 12) {
                        Image(systemName: icon)
                            .font(.system(size: 44, weight: .semibold))
                            .foregroundStyle(CinemaTheme.accent)
                        Text(title)
                            #if os(tvOS)
                            .font(.title2.weight(.bold))
                            #else
                            .font(.title.weight(.bold))
                            #endif
                            .foregroundStyle(CinemaTheme.foreground)
                            .multilineTextAlignment(.center)
                        Text(subtitle)
                            .font(.subheadline)
                            .foregroundStyle(CinemaTheme.mutedForeground)
                            .multilineTextAlignment(.center)
                    }
                    content
                }
                #if os(tvOS)
                .padding(44)
                .frame(maxWidth: 720)
                #else
                .padding(24)
                .frame(maxWidth: 440)
                #endif
                .background(CinemaTheme.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(CinemaTheme.border, lineWidth: 1)
                )
                .padding(.horizontal, 20)
                .padding(.vertical, 48)
            }
        }
        .preferredColorScheme(.dark)
    }
}
