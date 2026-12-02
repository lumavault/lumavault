import CinemaCore
import SwiftUI

// Feature stub replaced in M4.4 (LUM-171).
public struct CinemaHomeView: View {
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    public init(client: any CinemaLibraryClient, router: CinemaRouter) {
        self.client = client
        self.router = router
    }

    public var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()
            ProgressView("Loading Home...")
                .tint(CinemaTheme.accent)
        }
        .navigationTitle("Cinema")
    }
}
