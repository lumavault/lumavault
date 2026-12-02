import CryptoKit
import Foundation
import LumaVaultApple

public enum SignedArtCacheKey {
    // Strips rotating signed ticket query parameters so artwork for the same stored object
    // reuses cached bytes across refreshes without flickering or re-downloading.
    public static func cacheKey(for urlString: String) -> String? {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, var components = URLComponents(string: trimmed) else {
            return nil
        }
        guard let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            return nil
        }
        guard let host = components.host, !host.isEmpty else {
            return nil
        }
        components.scheme = scheme
        components.host = host.lowercased()
        components.query = nil
        components.fragment = nil
        return components.url?.absoluteString
    }

    static func filename(for cacheKey: String) -> String {
        let digest = SHA256.hash(data: Data(cacheKey.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}

public actor SignedArtLoader {
    public static let shared = SignedArtLoader()

    private let session: URLSession
    private let diskDirectory: URL?
    private let memoryCache = NSCache<NSString, NSData>()
    private var inFlight: [String: Task<Data?, Never>] = [:]

    public init(
        sessionConfiguration: URLSessionConfiguration? = nil,
        diskDirectory: URL? = SignedArtLoader.defaultDiskDirectory()
    ) {
        let config = AppleHTTP.makeCookieFreeConfiguration(base: sessionConfiguration ?? .ephemeral)
        self.session = URLSession(configuration: config)
        self.diskDirectory = diskDirectory
        self.memoryCache.countLimit = 200
        self.memoryCache.totalCostLimit = 64 * 1024 * 1024
        if let diskDirectory {
            try? FileManager.default.createDirectory(
                at: diskDirectory,
                withIntermediateDirectories: true
            )
        }
    }

    public func cachedData(for urlString: String) -> Data? {
        guard let key = SignedArtCacheKey.cacheKey(for: urlString) else {
            return nil
        }
        if let data = memoryCache.object(forKey: key as NSString) {
            return Data(referencing: data)
        }
        return loadFromDisk(cacheKey: key)
    }

    public func loadData(for urlString: String) async -> Data? {
        guard let key = SignedArtCacheKey.cacheKey(for: urlString),
              let url = URL(string: urlString) else {
            return nil
        }

        if let cached = cachedData(for: urlString) {
            return cached
        }

        if let existing = inFlight[key] {
            return await existing.value
        }

        let task = Task<Data?, Never> {
            do {
                let (data, response) = try await session.data(from: url)
                guard let http = response as? HTTPURLResponse,
                      (200..<300).contains(http.statusCode),
                      !data.isEmpty else {
                    return nil
                }
                return data
            } catch {
                return nil
            }
        }
        inFlight[key] = task
        let result = await task.value
        inFlight[key] = nil

        if let result {
            store(result, for: key)
        }
        return result
    }

    public func clearCache() {
        memoryCache.removeAllObjects()
        if let diskDirectory {
            try? FileManager.default.removeItem(at: diskDirectory)
            try? FileManager.default.createDirectory(
                at: diskDirectory,
                withIntermediateDirectories: true
            )
        }
    }

    private func store(_ data: Data, for cacheKey: String) {
        memoryCache.setObject(data as NSData, forKey: cacheKey as NSString, cost: data.count)
        guard let fileURL = diskURL(for: cacheKey) else { return }
        try? data.write(to: fileURL, options: .atomic)
    }

    private func loadFromDisk(cacheKey: String) -> Data? {
        guard let fileURL = diskURL(for: cacheKey),
              let data = try? Data(contentsOf: fileURL),
              !data.isEmpty else {
            return nil
        }
        memoryCache.setObject(data as NSData, forKey: cacheKey as NSString, cost: data.count)
        return data
    }

    private func diskURL(for cacheKey: String) -> URL? {
        diskDirectory?.appendingPathComponent(SignedArtCacheKey.filename(for: cacheKey))
    }

    public static func defaultDiskDirectory() -> URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("LumaVaultSignedArt", isDirectory: true)
    }
}
