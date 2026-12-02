import Foundation
import Security

public struct StoredSession: Codable, Equatable, Sendable {
    public let apiURL: URL
    public let portalURL: URL
    public let sessionToken: String

    public init(apiURL: URL, portalURL: URL, sessionToken: String) {
        self.apiURL = apiURL
        self.portalURL = portalURL
        self.sessionToken = sessionToken
    }
}

public struct PendingPairing: Codable, Equatable, Sendable {
    public let pairingID: String
    public let deviceSecret: String
    public let code: String
    public let apiURL: URL
    public let portalURL: URL
    public let expiresAt: Date
    public let pollIntervalSeconds: TimeInterval

    public init(
        pairingID: String,
        deviceSecret: String,
        code: String,
        apiURL: URL,
        portalURL: URL,
        expiresAt: Date,
        pollIntervalSeconds: TimeInterval
    ) {
        self.pairingID = pairingID
        self.deviceSecret = deviceSecret
        self.code = code
        self.apiURL = apiURL
        self.portalURL = portalURL
        self.expiresAt = expiresAt
        self.pollIntervalSeconds = pollIntervalSeconds
    }

    public func isExpired(now: Date = Date()) -> Bool {
        expiresAt <= now
    }
}

public protocol SessionStore: Sendable {
    func loadSession() throws -> StoredSession?
    func saveSession(_ session: StoredSession) throws
    func clearSession() throws

    func loadPendingPairing() throws -> PendingPairing?
    func savePendingPairing(_ pairing: PendingPairing) throws
    func clearPendingPairing() throws

    func clearAll() throws
}

public enum KeychainStoreError: Error, Equatable, Sendable {
    case unexpectedStatus(OSStatus)
}

// Clears stale Keychain items on the first launch after an app uninstall and reinstall.
// UserDefaults is removed on uninstall whereas iOS Keychain items persist.
public struct ReinstallGuard: Sendable {
    private let defaultsKey: String

    public init(defaultsKey: String = "com.lumavault.apple.hasLaunched") {
        self.defaultsKey = defaultsKey
    }

    public func clearIfFreshInstall(store: any SessionStore, defaults: UserDefaults = .standard) {
        guard !defaults.bool(forKey: defaultsKey) else {
            return
        }
        try? store.clearAll()
        defaults.set(true, forKey: defaultsKey)
    }
}

public final class KeychainSessionStore: SessionStore, Sendable {
    private let service: String
    private static let sessionAccount = "session"
    private static let pendingPairingAccount = "pending_pairing"

    public init(service: String = "com.lumavault.apple.session") {
        self.service = service
    }

    public func loadSession() throws -> StoredSession? {
        try load(StoredSession.self, account: Self.sessionAccount)
    }

    public func saveSession(_ session: StoredSession) throws {
        try save(session, account: Self.sessionAccount)
    }

    public func clearSession() throws {
        try delete(account: Self.sessionAccount)
    }

    public func loadPendingPairing() throws -> PendingPairing? {
        try load(PendingPairing.self, account: Self.pendingPairingAccount)
    }

    public func savePendingPairing(_ pairing: PendingPairing) throws {
        try save(pairing, account: Self.pendingPairingAccount)
    }

    public func clearPendingPairing() throws {
        try delete(account: Self.pendingPairingAccount)
    }

    public func clearAll() throws {
        try clearSession()
        try clearPendingPairing()
    }

    private func load<T: Decodable>(_ type: T.Type, account: String) throws -> T? {
        var query = baseQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess, let data = result as? Data else {
            throw KeychainStoreError.unexpectedStatus(status)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private func save<T: Encodable>(_ value: T, account: String) throws {
        let data = try JSONEncoder().encode(value)
        try delete(account: account)

        var query = baseQuery(account: account)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw KeychainStoreError.unexpectedStatus(status)
        }
    }

    private func delete(account: String) throws {
        let status = SecItemDelete(baseQuery(account: account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainStoreError.unexpectedStatus(status)
        }
    }

    private func baseQuery(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}

public final class InMemorySessionStore: SessionStore, @unchecked Sendable {
    private let lock = NSLock()
    private var session: StoredSession?
    private var pendingPairing: PendingPairing?

    public init(session: StoredSession? = nil, pendingPairing: PendingPairing? = nil) {
        self.session = session
        self.pendingPairing = pendingPairing
    }

    public func loadSession() throws -> StoredSession? {
        lock.withLock { session }
    }

    public func saveSession(_ session: StoredSession) throws {
        lock.withLock { self.session = session }
    }

    public func clearSession() throws {
        lock.withLock { self.session = nil }
    }

    public func loadPendingPairing() throws -> PendingPairing? {
        lock.withLock { pendingPairing }
    }

    public func savePendingPairing(_ pairing: PendingPairing) throws {
        lock.withLock { self.pendingPairing = pairing }
    }

    public func clearPendingPairing() throws {
        lock.withLock { self.pendingPairing = nil }
    }

    public func clearAll() throws {
        lock.withLock {
            session = nil
            pendingPairing = nil
        }
    }
}
