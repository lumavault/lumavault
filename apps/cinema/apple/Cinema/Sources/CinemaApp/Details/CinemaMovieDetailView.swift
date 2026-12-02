import CinemaCore
import SwiftUI

// Feature stub replaced in M4.5 (LUM-172).
public struct CinemaMovieDetailView: View {
    public let movieID: String
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    public init(movieID: String, client: any CinemaLibraryClient, router: CinemaRouter) {
        self.movieID = movieID
        self.client = client
        self.router = router
    }

    public var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()
            ProgressView("Loading movie...")
                .tint(CinemaTheme.accent)
        }
    }
}
