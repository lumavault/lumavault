import Foundation
import LumaVaultApple
import Testing

@Suite
struct SessionStoreTests {
    @Test func storesAndClearsSessionAndPendingPairing() throws {
        let store = InMemorySessionStore()
        let apiURL = URL(string: "https://api.example.com")!
        let portalURL = URL(string: "https://portal.example.com")!

        let session = StoredSession(apiURL: apiURL, portalURL: portalURL, sessionToken: "tok-1")
        try store.saveSession(session)
        #expect(try store.loadSession() == session)

        let pairing = PendingPairing(
            pairingID: "pair-1",
            deviceSecret: "secret-1",
            code: "AB23CD",
            apiURL: apiURL,
            portalURL: portalURL,
            expiresAt: Date().addingTimeInterval(300),
            pollIntervalSeconds: 5
        )
        try store.savePendingPairing(pairing)
        #expect(try store.loadPendingPairing() == pairing)

        try store.clearSession()
        #expect(try store.loadSession() == nil)
        #expect(try store.loadPendingPairing() == pairing)

        try store.clearAll()
        #expect(try store.loadPendingPairing() == nil)
    }

    @Test func reinstallGuardClearsKeychainOnlyOnFirstLaunch() throws {
        let suiteName = "com.lumavault.tests.reinstall.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let saved = StoredSession(
            apiURL: URL(string: "https://api.example.com")!,
            portalURL: URL(string: "https://portal.example.com")!,
            sessionToken: "stale-from-previous-install"
        )
        let store = InMemorySessionStore(session: saved)
        let guardCheck = ReinstallGuard(defaultsKey: "launched")

        // First launch after fresh install clears leftover Keychain state.
        guardCheck.clearIfFreshInstall(store: store, defaults: defaults)
        #expect(try store.loadSession() == nil)

        // Subsequent launches keep the new session intact.
        let fresh = StoredSession(
            apiURL: saved.apiURL,
            portalURL: saved.portalURL,
            sessionToken: "fresh-token"
        )
        try store.saveSession(fresh)
        guardCheck.clearIfFreshInstall(store: store, defaults: defaults)
        #expect(try store.loadSession() == fresh)
    }
}
