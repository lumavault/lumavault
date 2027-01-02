// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
@testable import CinemaCore
import Foundation
import Testing

@Suite
@MainActor
struct LocalPositionTests {
    static func episode(
        _ id: String,
        series: String = "s1",
        season: UInt32 = 1,
        number: UInt32,
        state: DownloadState = .downloaded,
        assetPath: String = ""
    ) -> DownloadEntry {
        DownloadEntry(
            target: .episode(id: id),
            mediaFileID: "file-\(id)",
            quality: .p1080,
            state: state,
            assetPath: assetPath,
            details: OfflineDetails(
                title: .episode(
                    series: DownloadedSeries(id: series, title: "Show \(series)"),
                    episode: DownloadedEpisode(
                        id: id,
                        seasonNumber: season,
                        episodeNumber: number,
                        title: "Episode \(id)",
                        runtimeMinutes: 50,
                        overview: ""
                    )
                ),
                audioTracks: [
                    DownloadedAudioTrack(id: "a1", language: "ja", label: "Japanese", codec: "eac3", channels: 6, isDefault: true),
                ],
                mainAudioLanguage: "hi",
                originalLanguage: "ja"
            )
        )
    }

    @Test func savesAndReloadsPositionsAndStartsOverOnceFinished() throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        let positions = LocalPositionStore(store: h.store)

        // Nothing is written before the downloads folder exists.
        positions.save(target: .movie(id: "m1"), positionMs: 10_000, durationMs: 100_000, listed: ["movie:m1"])
        #expect(!FileManager.default.fileExists(atPath: positions.fileURL.path))

        try h.store.save([DownloadEngineHarness.movie()])
        positions.save(target: .movie(id: "m1"), positionMs: 10_000, durationMs: 100_000, listed: ["movie:m1"])
        #expect(LocalPositionStore(store: h.store).resumePosition(for: .movie(id: "m1")) == 10_000)

        positions.save(target: .movie(id: "m1"), positionMs: 95_000, durationMs: 100_000, listed: ["movie:m1"])
        #expect(positions.resumePosition(for: .movie(id: "m1")) == 0)
        #expect(positions.resumePosition(for: .movie(id: "other")) == 0)
    }

    @Test func dropsPositionsOfDownloadsNoLongerListed() throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.store.save([DownloadEngineHarness.movie()])
        let positions = LocalPositionStore(store: h.store)
        positions.save(target: .movie(id: "gone"), positionMs: 5_000, durationMs: 100_000, listed: ["movie:gone"])
        positions.save(target: .movie(id: "m1"), positionMs: 7_000, durationMs: 100_000, listed: ["movie:m1"])
        #expect(Set(positions.load().keys) == ["movie:m1"])

        // A list that could not be read prunes nothing.
        positions.save(target: .movie(id: "new"), positionMs: 1_000, durationMs: 100_000, listed: nil)
        #expect(Set(positions.load().keys) == ["movie:m1", "movie:new"])
    }

    @Test func onlyAFinishedDownloadWithItsAssetPlays() throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.makeAsset("done.movpkg")
        try h.store.save([
            Self.episode("e1", number: 1, assetPath: h.assetPath("done.movpkg")),
            Self.episode("e2", number: 2, state: .paused, assetPath: h.assetPath("done.movpkg")),
            Self.episode("e3", number: 3, assetPath: h.assetPath("missing.movpkg")),
        ])
        let source = DownloadPlaybackSource(store: h.store, engine: nil)
        source.savePosition(target: .episode(id: "e1"), positionMs: 12_000, durationMs: 3_000_000)

        let item = try #require(source.item(for: .episode(id: "e1")))
        #expect(item.assetURL.path.hasSuffix("done.movpkg"))
        #expect(item.title == "Show s1")
        #expect(item.subtitle == "S1 E1 • Episode e1")
        #expect(item.titleKey == "series:s1")
        #expect(item.mainAudioLanguage == "hi")
        #expect(item.originalLanguage == "ja")
        #expect(item.audioTracks.map(\.language) == ["ja"])
        #expect(item.devicePositionMs == 12_000)
        #expect(source.item(for: .episode(id: "e2")) == nil)
        #expect(source.item(for: .episode(id: "e3")) == nil)
        #expect(source.item(for: .movie(id: "m1")) == nil)
    }

    @Test func upNextIsTheNextFinishedEpisodeOfTheSameSeries() throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.makeAsset()
        let asset = h.assetPath()
        try h.store.save([
            Self.episode("s2e1", season: 2, number: 1, assetPath: asset),
            Self.episode("s1e4", number: 4, assetPath: asset),
            Self.episode("s1e2", number: 2, assetPath: asset),
            Self.episode("s1e3", number: 3, state: .downloading, assetPath: asset),
            Self.episode("other", series: "s9", number: 3, assetPath: asset),
        ])
        let source = DownloadPlaybackSource(store: h.store, engine: nil)

        #expect(source.nextDownloadedEpisode(after: .episode(id: "s1e2"))?.id == "s1e4")
        #expect(source.nextDownloadedEpisode(after: .episode(id: "s1e4"))?.id == "s2e1")
        #expect(source.nextDownloadedEpisode(after: .episode(id: "s2e1")) == nil)
        #expect(source.nextDownloadedEpisode(after: .movie(id: "m1")) == nil)
    }

    @Test func readsTheEnginesLiveListWhenItHoldsThisPerson() async throws {
        let h = DownloadEngineHarness()
        defer { h.cleanUp() }
        try h.makeAsset()
        try h.store.save([DownloadEngineHarness.movie(state: .downloaded, assetPath: h.assetPath())])
        await h.engine.activate(h.store)
        // The saved index is out of date; the engine's list is what counts.
        try h.store.save([])

        let source = DownloadPlaybackSource(store: h.store, engine: h.engine)
        #expect(source.item(for: .movie(id: "m1")) != nil)
    }
}
#endif
