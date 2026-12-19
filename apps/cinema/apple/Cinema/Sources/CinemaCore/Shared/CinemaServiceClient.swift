import Connect
import Foundation
import LumaVaultSDK

// Focused viewer-only Cinema RPC surface. Library management RPCs are intentionally omitted
// because the Apple app is strictly a library player.
public protocol CinemaLibraryClient: Sendable {
    func getHome() async throws -> Lumavault_Cinema_V1_GetHomeResponse
    func listMovies(query: String, pageSize: Int32, pageToken: String) async throws -> Lumavault_Cinema_V1_ListMoviesResponse
    func listSeries(query: String, pageSize: Int32, pageToken: String) async throws -> Lumavault_Cinema_V1_ListSeriesResponse
    func getMovie(movieID: String) async throws -> Lumavault_Cinema_V1_GetMovieResponse
    func getSeries(seriesID: String) async throws -> Lumavault_Cinema_V1_GetSeriesResponse
    func getPlayback(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetPlaybackResponse
    // The ID of the stored file the target plays now, empty when none is stored.
    func getPlaybackFile(target: PlaybackTarget) async throws -> String
    func reportProgress(
        target: PlaybackTarget,
        positionMs: UInt64,
        durationMs: UInt64
    ) async throws -> Lumavault_Cinema_V1_ReportProgressResponse
    func setWatched(
        target: PlaybackTarget,
        watched: Bool
    ) async throws -> Lumavault_Cinema_V1_SetWatchedResponse
}

public final class ConnectCinemaLibraryClient: CinemaLibraryClient, Sendable {
    private let client: Lumavault_Cinema_V1_CinemaServiceClientInterface

    public init(client: Lumavault_Cinema_V1_CinemaServiceClientInterface) {
        self.client = client
    }

    public func getHome() async throws -> Lumavault_Cinema_V1_GetHomeResponse {
        try await client.getHome(
            request: Lumavault_Cinema_V1_GetHomeRequest(),
            headers: [:]
        ).result.get()
    }

    public func listMovies(
        query: String,
        pageSize: Int32,
        pageToken: String
    ) async throws -> Lumavault_Cinema_V1_ListMoviesResponse {
        var request = Lumavault_Cinema_V1_ListMoviesRequest()
        request.query = query
        request.pageSize = pageSize
        request.pageToken = pageToken
        return try await client.listMovies(request: request, headers: [:]).result.get()
    }

    public func listSeries(
        query: String,
        pageSize: Int32,
        pageToken: String
    ) async throws -> Lumavault_Cinema_V1_ListSeriesResponse {
        var request = Lumavault_Cinema_V1_ListSeriesRequest()
        request.query = query
        request.pageSize = pageSize
        request.pageToken = pageToken
        return try await client.listSeries(request: request, headers: [:]).result.get()
    }

    public func getMovie(movieID: String) async throws -> Lumavault_Cinema_V1_GetMovieResponse {
        var request = Lumavault_Cinema_V1_GetMovieRequest()
        request.movieID = movieID
        return try await client.getMovie(request: request, headers: [:]).result.get()
    }

    public func getSeries(seriesID: String) async throws -> Lumavault_Cinema_V1_GetSeriesResponse {
        var request = Lumavault_Cinema_V1_GetSeriesRequest()
        request.seriesID = seriesID
        return try await client.getSeries(request: request, headers: [:]).result.get()
    }

    public func getPlayback(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetPlaybackResponse {
        var request = Lumavault_Cinema_V1_GetPlaybackRequest()
        request.target = target.playableRef
        request.capabilities = capabilities
        return try await client.getPlayback(request: request, headers: [:]).result.get()
    }

    public func getPlaybackFile(target: PlaybackTarget) async throws -> String {
        var request = Lumavault_Cinema_V1_GetPlaybackFileRequest()
        request.target = target.playableRef
        return try await client.getPlaybackFile(request: request, headers: [:]).result.get().mediaFileID
    }

    public func reportProgress(
        target: PlaybackTarget,
        positionMs: UInt64,
        durationMs: UInt64
    ) async throws -> Lumavault_Cinema_V1_ReportProgressResponse {
        var request = Lumavault_Cinema_V1_ReportProgressRequest()
        request.target = target.playableRef
        request.positionMs = positionMs
        request.durationMs = durationMs
        return try await client.reportProgress(request: request, headers: [:]).result.get()
    }

    public func setWatched(
        target: PlaybackTarget,
        watched: Bool
    ) async throws -> Lumavault_Cinema_V1_SetWatchedResponse {
        var request = Lumavault_Cinema_V1_SetWatchedRequest()
        request.target = target.playableRef
        request.watched = watched
        return try await client.setWatched(request: request, headers: [:]).result.get()
    }
}
