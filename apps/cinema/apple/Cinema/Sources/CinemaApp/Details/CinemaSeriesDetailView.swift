import CinemaCore
import SwiftUI

// Feature stub replaced in M4.5 (LUM-172).
public struct CinemaSeriesDetailView: View {
    public let seriesID: String
    public let client: any CinemaLibraryClient
    public let router: CinemaRouter

    public init(seriesID: String, client: any CinemaLibraryClient, router: CinemaRouter) {
        self.seriesID = seriesID
        self.client = client
        self.router = router
    }

    public var body: some View {
        ZStack {
            CinemaTheme.background.ignoresSafeArea()
            ProgressView("Loading series...")
                .tint(CinemaTheme.accent)
        }
    }
}
