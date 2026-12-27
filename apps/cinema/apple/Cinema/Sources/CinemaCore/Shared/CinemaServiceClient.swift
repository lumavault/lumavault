import Connect
import Foundation
import LumaVaultSDK
import SwiftProtobuf

// Focused viewer-only Cinema RPC surface. Library management RPCs are intentionally omitted
// because the Apple app is strictly a library player.
public protocol CinemaLibraryClient: Sendable {
    func getHome() async throws -> Lumavault_Cinema_V1_GetHomeResponse
    func listTitles(
        query: String,
        kind: Lumavault_Cinema_V1_CatalogKind,
        pageSize: Int32,
        pageToken: String
    ) async throws -> Lumavault_Cinema_V1_ListTitlesResponse
    func getMovie(movieID: String) async throws -> Lumavault_Cinema_V1_GetMovieResponse
    func getSeries(seriesID: String) async throws -> Lumavault_Cinema_V1_GetSeriesResponse
    func getPlayback(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetPlaybackResponse
    // Each quality the device can download a library title in, highest first, with its size.
    // Fails with FAILED_PRECONDITION when the device can't play it.
    func getDownloadOptions(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetDownloadOptionsResponse
    // A 7-day download master in the quality maxQuality names, which is required. Fails as
    // getDownloadOptions does.
    func startDownload(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_StartDownloadResponse
    // The ID of the stored file the target plays now, empty when none is stored.
    func getPlaybackFile(target: PlaybackTarget) async throws -> String
    // watchedAt is set only on a report sent late, after watching offline. The server then
    // keeps it only if it is newer than the stored progress.
    func reportProgress(
        target: PlaybackTarget,
        positionMs: UInt64,
        durationMs: UInt64,
        watchedAt: Date?
    ) async throws -> Lumavault_Cinema_V1_ReportProgressResponse
    func setWatched(
        target: PlaybackTarget,
        watched: Bool
    ) async throws -> Lumavault_Cinema_V1_SetWatchedResponse
    // The TMDB IDs of every title on the caller's My List.
    func getMyListIDs() async throws -> Lumavault_Cinema_V1_GetMyListIdsResponse
    func addToMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws
    func removeFromMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws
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

    public func listTitles(
        query: String,
        kind: Lumavault_Cinema_V1_CatalogKind,
        pageSize: Int32,
        pageToken: String
    ) async throws -> Lumavault_Cinema_V1_ListTitlesResponse {
        var request = Lumavault_Cinema_V1_ListTitlesRequest()
        request.query = query
        request.kind = kind
        request.pageSize = pageSize
        request.pageToken = pageToken
        return try await client.listTitles(request: request, headers: [:]).result.get()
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

    public func getDownloadOptions(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_GetDownloadOptionsResponse {
        var request = Lumavault_Cinema_V1_GetDownloadOptionsRequest()
        request.target = target.playableRef
        request.capabilities = capabilities
        return try await client.getDownloadOptions(request: request, headers: [:]).result.get()
    }

    public func startDownload(
        target: PlaybackTarget,
        capabilities: Lumavault_Cinema_V1_PlaybackCapabilities
    ) async throws -> Lumavault_Cinema_V1_StartDownloadResponse {
        var request = Lumavault_Cinema_V1_StartDownloadRequest()
        request.target = target.playableRef
        request.capabilities = capabilities
        return try await client.startDownload(request: request, headers: [:]).result.get()
    }

    public func getPlaybackFile(target: PlaybackTarget) async throws -> String {
        var request = Lumavault_Cinema_V1_GetPlaybackFileRequest()
        request.target = target.playableRef
        return try await client.getPlaybackFile(request: request, headers: [:]).result.get().mediaFileID
    }

    public func reportProgress(
        target: PlaybackTarget,
        positionMs: UInt64,
        durationMs: UInt64,
        watchedAt: Date?
    ) async throws -> Lumavault_Cinema_V1_ReportProgressResponse {
        var request = Lumavault_Cinema_V1_ReportProgressRequest()
        request.target = target.playableRef
        request.positionMs = positionMs
        request.durationMs = durationMs
        if let watchedAt {
            request.watchedAt = Google_Protobuf_Timestamp(date: watchedAt)
        }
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

    public func getMyListIDs() async throws -> Lumavault_Cinema_V1_GetMyListIdsResponse {
        try await client.getMyListIds(
            request: Lumavault_Cinema_V1_GetMyListIdsRequest(),
            headers: [:]
        ).result.get()
    }

    public func addToMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {
        var request = Lumavault_Cinema_V1_AddToMyListRequest()
        request.title = title
        _ = try await client.addToMyList(request: request, headers: [:]).result.get()
    }

    public func removeFromMyList(title: Lumavault_Cinema_V1_TmdbTitleRef) async throws {
        var request = Lumavault_Cinema_V1_RemoveFromMyListRequest()
        request.title = title
        _ = try await client.removeFromMyList(request: request, headers: [:]).result.get()
    }
}
