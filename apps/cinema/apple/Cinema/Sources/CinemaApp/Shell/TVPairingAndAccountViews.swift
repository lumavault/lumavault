#if os(tvOS)
import CinemaCore
import CoreImage
import CoreImage.CIFilterBuiltins
import LumaVaultApple
import SwiftUI
import UIKit

struct TVSignInView: View {
    let server: ServerEndpoint
    let pendingCode: String?
    let session: LumaVaultSession

    private var pairPortalURL: URL {
        if let pendingCode,
           let url = ServerAddress.portalPairingURL(portalURL: server.portalURL, code: pendingCode) {
            return url
        }
        let base = server.portalURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: "\(base)/pair") ?? server.portalURL
    }

    private var displayPairURL: String {
        let base = server.portalURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return "\(base)/pair"
    }

    var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()

            VStack(spacing: 32) {
                VStack(spacing: 10) {
                    Image(systemName: "appletv.fill")
                        .font(.system(size: 52, weight: .semibold))
                        .foregroundStyle(CinemaTheme.accent)
                    Text("Sign in to LumaVault Cinema")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(CinemaTheme.foreground)
                    Text("Scan the QR code with your phone or open the address below in your browser.")
                        .font(.callout)
                        .foregroundStyle(CinemaTheme.mutedForeground)
                        .multilineTextAlignment(.center)
                }

                if let pendingCode {
                    HStack(spacing: 56) {
                        QRCodeImageView(content: pairPortalURL.absoluteString)
                            .frame(width: 260, height: 260)
                            .padding(18)
                            .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))

                        VStack(alignment: .leading, spacing: 18) {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("1. Go to")
                                    .font(.callout.weight(.semibold))
                                    .foregroundStyle(CinemaTheme.mutedForeground)
                                Text(displayPairURL)
                                    .font(.headline.monospaced())
                                    .foregroundStyle(CinemaTheme.foreground)
                                    .lineLimit(2)
                            }

                            VStack(alignment: .leading, spacing: 6) {
                                Text("2. Enter this code")
                                    .font(.callout.weight(.semibold))
                                    .foregroundStyle(CinemaTheme.mutedForeground)
                                Text(formattedCode(pendingCode))
                                    .font(.system(size: 62, weight: .bold, design: .monospaced))
                                    .foregroundStyle(CinemaTheme.accent)
                            }

                            HStack(spacing: 12) {
                                ProgressView()
                                    .tint(CinemaTheme.accent)
                                Text("Waiting for approval...")
                                    .font(.callout)
                                    .foregroundStyle(CinemaTheme.mutedForeground)
                            }
                            .padding(.top, 4)
                        }
                        .frame(maxWidth: 460, alignment: .leading)
                    }
                    .padding(36)
                    .background(CinemaTheme.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 24, style: .continuous)
                            .stroke(CinemaTheme.border, lineWidth: 1)
                    )
                } else {
                    VStack(spacing: 16) {
                        ProgressView()
                            .tint(CinemaTheme.accent)
                        Text(session.isWorking ? "Requesting pairing code..." : "Ready to pair with \(server.apiURL.host ?? server.apiURL.absoluteString)")
                            .font(.callout)
                            .foregroundStyle(CinemaTheme.mutedForeground)
                    }
                    .padding(40)
                    .background(CinemaTheme.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 24, style: .continuous)
                            .stroke(CinemaTheme.border, lineWidth: 1)
                    )
                }

                if let error = session.errorMessage {
                    Text(error)
                        .font(.callout)
                        .foregroundStyle(Color.red.opacity(0.92))
                        .multilineTextAlignment(.center)
                }

                HStack(spacing: 24) {
                    Button {
                        Task { await session.startDevicePairing() }
                    } label: {
                        Text(pendingCode == nil ? "Get Pairing Code" : "Get New Code")
                    }
                    .cinemaPrimaryButton()
                    .disabled(session.isWorking)

                    Button {
                        Task { await session.switchServer() }
                    } label: {
                        Text("Change Server")
                    }
                    .cinemaSecondaryButton()
                    .disabled(session.isWorking)
                }
            }
            .padding(48)
        }
        .preferredColorScheme(.dark)
        .task {
            if pendingCode == nil && !session.isWorking {
                await session.startDevicePairing()
            }
        }
        .task(id: pendingCode) {
            guard pendingCode != nil else { return }
            while !Task.isCancelled {
                let interval = max(session.pendingPairingPollInterval, 2)
                try? await Task.sleep(for: .seconds(interval))
                guard !Task.isCancelled else { return }
                await session.pollPendingPairing()
                if case .signingIn = session.state {
                    continue
                }
                return
            }
        }
    }

    private func formattedCode(_ raw: String) -> String {
        guard raw.count == 6 else { return raw }
        let mid = raw.index(raw.startIndex, offsetBy: 3)
        return "\(raw[..<mid]) \(raw[mid...])"
    }
}

struct TVAccountTabView: View {
    let storedSession: StoredSession
    let viewer: ViewerInfo
    let session: LumaVaultSession
    @State private var isSwitchServerConfirmPresented = false

    private var serverHost: String {
        storedSession.apiURL.host ?? storedSession.apiURL.absoluteString
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Account") {
                    LabeledContent("Name", value: viewer.user.name.isEmpty ? "Viewer" : viewer.user.name)
                    LabeledContent("Email", value: viewer.user.email)
                    if let household = viewer.household {
                        LabeledContent("Household", value: household.name)
                    }
                }

                Section("Server") {
                    LabeledContent("Address", value: serverHost)
                }

                Section {
                    Button("Sign Out", role: .destructive) {
                        Task { await session.signOut() }
                    }
                    Button("Switch Server", role: .destructive) {
                        isSwitchServerConfirmPresented = true
                    }
                }
            }
            .frame(maxWidth: 960)
            .frame(maxWidth: .infinity)
            .background(CinemaTheme.background.ignoresSafeArea())
        }
        .preferredColorScheme(.dark)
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
            Text("You will be signed out of \(serverHost) and asked to connect to another server.")
        }
    }
}

struct QRCodeImageView: View {
    let content: String

    var body: some View {
        if let uiImage = Self.generateQRCode(from: content) {
            Image(uiImage: uiImage)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
        } else {
            Image(systemName: "qrcode")
                .resizable()
                .scaledToFit()
                .foregroundStyle(.black)
                .padding(24)
        }
    }

    private static func generateQRCode(from text: String) -> UIImage? {
        let context = CIContext()
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let outputImage = filter.outputImage else { return nil }
        let scaled = outputImage.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}
#endif
