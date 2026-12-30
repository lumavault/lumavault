#if os(iOS)
import AVFoundation
import Combine
import SwiftUI

// Takes the place of the picture while the video shows on another screen, by AirPlay or by
// cable, and names that screen. It reads this from the player and draws nothing otherwise.
struct ExternalScreenPanel: View {
    let player: AVPlayer

    @State private var isOnExternalScreen = false
    @State private var deviceName: String?

    // The audio outputs that belong to a screen. The video's screen is named after the one in use.
    private nonisolated static let screenPorts: Set<AVAudioSession.Port> = [
        .airPlay, .HDMI, .displayPort, .thunderbolt,
    ]

    var body: some View {
        ZStack {
            if isOnExternalScreen {
                Color.black
                    .ignoresSafeArea()
                // The message sits in the upper half, clear of the play and skip buttons.
                VStack(spacing: 0) {
                    HStack(spacing: 10) {
                        Image(systemName: "tv")
                            .font(.title2)
                            .foregroundStyle(.white.opacity(0.75))
                        Text(deviceName.map { "Playing on \($0)" } ?? "Playing on another screen")
                            .font(.headline)
                            .foregroundStyle(.white)
                            .lineLimit(2)
                    }
                    .padding(.horizontal, 32)
                    .frame(maxHeight: .infinity)
                    .accessibilityElement(children: .combine)
                    Color.clear
                        .frame(maxHeight: .infinity)
                }
            }
        }
        .allowsHitTesting(false)
        .task {
            for await isActive in player.publisher(for: \.isExternalPlaybackActive).values {
                isOnExternalScreen = isActive
                deviceName = isActive ? await Self.currentScreenName() : nil
            }
        }
        .task {
            // The name can arrive, or change, after the video has moved to the screen.
            for await _ in NotificationCenter.default.notifications(named: AVAudioSession.routeChangeNotification) {
                guard isOnExternalScreen else { continue }
                deviceName = await Self.currentScreenName()
            }
        }
    }

    // Reading the route can block on the audio system, so it runs off the main thread.
    private nonisolated static func currentScreenName() async -> String? {
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
        let name = outputs.first { screenPorts.contains($0.portType) }?.portName
        return name?.isEmpty == false ? name : nil
    }
}
#endif
