// Downloads are an iPhone and iPad feature; macOS builds them only so swift test can run.
#if !os(tvOS)
import Foundation

// Which background download session a download runs on.
public enum DownloadNetwork: String, Sendable, CaseIterable {
    // Wi-Fi only. Personal Hotspot and Low Data Mode count as cellular here.
    case wifiOnly
    case cellular

    public var sessionIdentifier: String {
        "xyz.lumavault.cinema.downloads.\(rawValue)"
    }
}

// The Download over cellular setting, kept per device and off by default.
public struct DownloadSettings: @unchecked Sendable {
    public static let allowsCellularKey = "lumavault.cinema.downloads.allowsCellular"

    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public var allowsCellular: Bool {
        get { defaults.bool(forKey: Self.allowsCellularKey) }
        nonmutating set { defaults.set(newValue, forKey: Self.allowsCellularKey) }
    }

    public var network: DownloadNetwork {
        allowsCellular ? .cellular : .wifiOnly
    }
}
#endif
