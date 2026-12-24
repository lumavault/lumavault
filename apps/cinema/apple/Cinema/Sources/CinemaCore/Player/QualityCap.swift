import Foundation
import LumaVaultSDK
import Observation

// The highest quality the viewer wants to stream. Auto sets no limit.
public enum QualityCap: String, CaseIterable, Sendable {
    case auto
    case uhd = "4k"
    case p1080 = "1080p"
    case p720 = "720p"
    case p480 = "480p"

    public init?(tier: Lumavault_Cinema_V1_QualityTier) {
        guard let cap = Self.allCases.first(where: { $0 != .auto && $0.tier == tier }) else { return nil }
        self = cap
    }

    // The quality a picture size reaches, by width or height, whichever gets there first, since
    // widescreen films are shorter than their tier. Same rule as TIER_MIN_SIZE in the API. Nil
    // until the size is known.
    public init?(pictureSize size: CGSize) {
        guard size.width > 0, size.height > 0 else { return nil }
        if size.width >= 3200 || size.height >= 1800 {
            self = .uhd
        } else if size.width >= 1600 || size.height >= 900 {
            self = .p1080
        } else if size.width >= 1100 || size.height >= 650 {
            self = .p720
        } else {
            self = .p480
        }
    }

    public var tier: Lumavault_Cinema_V1_QualityTier {
        switch self {
        case .auto: .unspecified
        case .uhd: .qualityTier4K
        case .p1080: .qualityTier1080P
        case .p720: .qualityTier720P
        case .p480: .qualityTier480P
        }
    }

    public var label: String {
        switch self {
        case .auto: "Auto"
        case .uhd: "4K"
        case .p1080, .p720, .p480: rawValue
        }
    }

    // Auto's name in the player's menu, with the quality on screen while Auto is the choice.
    public static func autoLabel(choice: QualityCap, pictureSize: CGSize) -> String {
        guard choice == .auto, let playing = QualityCap(pictureSize: pictureSize) else { return auto.label }
        return "\(auto.label) (\(playing.label))"
    }

    // What this choice amounts to for a title with these qualities, highest first: the best one
    // within it, or the smallest when all are above it.
    public func effective(among qualities: [QualityCap]) -> QualityCap {
        guard self != .auto, let smallest = qualities.last else { return self }
        let order = Self.allCases
        return qualities.first { order.firstIndex(of: $0)! >= order.firstIndex(of: self)! } ?? smallest
    }
}

// The viewer's choice, one per device and kept across titles.
@Observable
@MainActor
public final class QualityCapSetting {
    public static let shared = QualityCapSetting()
    static let key = "lumavault.cinema.player.qualityCap"

    public var cap: QualityCap {
        didSet { defaults.set(cap.rawValue, forKey: Self.key) }
    }

    @ObservationIgnored private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        cap = defaults.string(forKey: Self.key).flatMap(QualityCap.init(rawValue:)) ?? .auto
    }
}
