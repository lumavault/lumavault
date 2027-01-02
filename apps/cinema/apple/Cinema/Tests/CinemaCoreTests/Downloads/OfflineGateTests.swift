// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import CinemaCore
import Foundation
import LumaVaultApple
import LumaVaultSDK
import Testing

@Suite
@MainActor
struct OfflineGateTests {
    private static let stored = StoredSession(
        apiURL: URL(string: "https://api.example.com")!,
        portalURL: URL(string: "https://portal.example.com")!,
        sessionToken: "tok"
    )
    private static let offline = AuthState.connectionError(stored, message: "Could not reach the server.")
    private static let online: AuthState = {
        var user = Lumavault_Iam_V1_User()
        user.id = "user-1"
        return .signedIn(stored, ViewerInfo(user: user, household: nil, role: .member))
    }()

    private static func makeHome() -> URL {
        FileManager.default.temporaryDirectory
            .appending(path: "lumavault-offline-gate-test-\(UUID().uuidString)", directoryHint: .isDirectory)
    }

    private static func entry(_ id: String) -> DownloadEntry {
        DownloadEntry(
            target: .movie(id: id),
            mediaFileID: "file-\(id)",
            quality: .p1080,
            state: .downloaded,
            details: OfflineDetails(
                title: .movie(DownloadedMovie(id: id, title: "Film", releaseYear: 2020, runtimeMinutes: 100, overview: "")),
                audioTracks: [],
                originalLanguage: "en"
            )
        )
    }

    private static func save(_ entries: [DownloadEntry], for userID: String, home: URL) throws {
        try #require(DownloadIndexStore(userID: userID, homeDirectory: home)).save(entries)
    }

    @Test func launchWithNoServerAndDownloadsOpensTheOfflineView() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)
        let gate = OfflineGate(homeDirectory: home)

        #expect(gate.launchViewerTimeout() == OfflineGate.viewerTimeout)
        #expect(gate.offlineUserID(for: .loading) == nil)
        #expect(gate.offlineUserID(for: Self.offline) == "user-1")
    }

    @Test func launchWithNoServerAndNoDownloadsKeepsTheErrorScreenAndWaits() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([], for: "user-1", home: home)
        let gate = OfflineGate(homeDirectory: home)

        #expect(gate.launchViewerTimeout() == nil)
        #expect(gate.offlineUserID(for: Self.offline) == nil)
    }

    @Test func losingTheServerAndGettingItBackSwitchesBothWays() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)
        let gate = OfflineGate(homeDirectory: home)

        #expect(gate.offlineUserID(for: Self.online) == nil)
        #expect(gate.offlineUserID(for: Self.offline) == "user-1")
        #expect(gate.offlineUserID(for: Self.online) == nil)
        #expect(gate.offlineUserID(for: Self.offline) == "user-1")
    }

    @Test func losingTheServerWithoutDownloadsKeepsTheErrorScreen() {
        let home = Self.makeHome()
        let gate = OfflineGate(homeDirectory: home)

        #expect(gate.offlineUserID(for: Self.online) == nil)
        #expect(gate.offlineUserID(for: Self.offline) == nil)
        #expect(gate.offlineUserID(for: Self.online) == nil)
    }

    @Test func deletingTheLastDownloadOfflineKeepsTheOfflineView() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)
        let gate = OfflineGate(homeDirectory: home)

        #expect(gate.offlineUserID(for: Self.offline) == "user-1")
        try Self.save([], for: "user-1", home: home)
        #expect(gate.offlineUserID(for: .connectionError(Self.stored, message: "Still down.")) == "user-1")

        // Once the server answers, the next outage looks again.
        #expect(gate.offlineUserID(for: Self.online) == nil)
        #expect(gate.offlineUserID(for: Self.offline) == nil)
    }

    private static func watching(_ userID: String, hasCinema: Bool = true) -> AuthState {
        var user = Lumavault_Iam_V1_User()
        user.id = userID
        var household = Lumavault_Iam_V1_Household()
        household.allowance.enabledApps = hasCinema ? [.cinema] : []
        return .signedIn(stored, ViewerInfo(user: user, household: household, role: .member))
    }

    @Test func theUpdateScreenShowsTheSignedInPersonsDownloads() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)

        let gate = OfflineGate(homeDirectory: home)
        #expect(gate.offlineUserID(for: Self.watching("user-1"), isUpdateShown: false) == nil)
        #expect(gate.offlineUserID(for: Self.watching("user-1"), isUpdateShown: true) == "user-1")
        #expect(gate.offlineUserID(for: Self.offline, isUpdateShown: true) == "user-1")
    }

    @Test func theUpdateScreenHidesDownloadsThePersonMayNotWatch() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)

        let gate = OfflineGate(homeDirectory: home)
        #expect(gate.offlineUserID(for: Self.watching("user-2"), isUpdateShown: true) == nil)
        #expect(gate.offlineUserID(for: Self.watching("user-1", hasCinema: false), isUpdateShown: true) == nil)
    }

    @Test func signedOutStatesNeverShowDownloads() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)
        let gate = OfflineGate(homeDirectory: home)
        let server = ServerEndpoint(apiURL: Self.stored.apiURL, portalURL: Self.stored.portalURL, needsSetup: false)

        #expect(gate.offlineUserID(for: .needsServer) == nil)
        #expect(gate.offlineUserID(for: .signedOut(server)) == nil)
        #expect(gate.offlineUserID(for: .signingIn(server, code: "AB23CD")) == nil)
    }

    @Test func twoPeoplesDownloadsShowNeither() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)
        try Self.save([Self.entry("m2")], for: "user-2", home: home)
        let gate = OfflineGate(homeDirectory: home)

        #expect(gate.downloadsOwner() == nil)
        #expect(gate.launchViewerTimeout() == nil)
        #expect(gate.offlineUserID(for: Self.offline) == nil)
    }

    @Test func anEmptyFolderBesideOnePersonsDownloadsDoesNotCount() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)
        try Self.save([], for: "user-2", home: home)

        #expect(OfflineGate(homeDirectory: home).downloadsOwner() == "user-1")
    }

    @Test func anUnreadableIndexCountsAsDownloads() throws {
        let home = Self.makeHome()
        defer { try? FileManager.default.removeItem(at: home) }
        try Self.save([Self.entry("m1")], for: "user-1", home: home)
        let other = try #require(DownloadIndexStore(userID: "user-2", homeDirectory: home))
        try FileManager.default.createDirectory(at: other.folder, withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: other.indexURL)

        #expect(OfflineGate(homeDirectory: home).downloadsOwner() == nil)
    }
}
#endif
