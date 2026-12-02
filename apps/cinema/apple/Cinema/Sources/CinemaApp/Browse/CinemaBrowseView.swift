import CinemaCore
import SwiftUI

// Feature stub replaced in M4.6 (LUM-173).
public struct CinemaBrowseView: View {
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    public init(client: any CinemaLibraryClient, router: CinemaRouter) {
        self.client = client
        self.router = router
    }

    public var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()
            ProgressView("Loading Library...")
                .tint(CinemaTheme.accent)
        }
        .navigationTitle("Browse")
    }
}
