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
