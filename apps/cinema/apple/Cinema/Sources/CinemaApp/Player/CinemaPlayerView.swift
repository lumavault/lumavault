import CinemaCore
import SwiftUI

// Feature stub replaced in M4.7 (LUM-174).
public struct CinemaPlayerView: View {
    public let target: PlaybackTarget
    public let client: any CinemaLibraryClient
    public let coordinator: CinemaPlayerCoordinator
    public let onDismiss: () -> Void

    public init(
        target: PlaybackTarget,
        client: any CinemaLibraryClient,
        coordinator: CinemaPlayerCoordinator,
        onDismiss: @escaping () -> Void
    ) {
        self.target = target
        self.client = client
        self.coordinator = coordinator
        self.onDismiss = onDismiss
    }

    public var body: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            Button("Close", action: onDismiss)
                .padding()
        }
    }
}
