import CinemaCore
import Foundation
import Testing

@Suite
struct QualityCapTests {
    @Test func aChoiceTheTitleLacksCountsAsTheBestOneWithinIt() {
        #expect(QualityCap.auto.effective(among: [.p1080, .p720]) == .auto)
        #expect(QualityCap.p720.effective(among: [.uhd, .p1080, .p720, .p480]) == .p720)
        #expect(QualityCap.uhd.effective(among: [.p1080, .p720]) == .p1080)
        #expect(QualityCap.p1080.effective(among: [.uhd, .p720]) == .p720)
        #expect(QualityCap.p480.effective(among: [.uhd, .p1080]) == .p1080)
        #expect(QualityCap.uhd.effective(among: []) == .uhd)
    }

    @Test func everyTierHasItsChoice() {
        for cap in QualityCap.allCases where cap != .auto {
            #expect(QualityCap(tier: cap.tier) == cap)
        }
        #expect(QualityCap(tier: .unspecified) == nil)
    }

    @Test @MainActor func theDeviceKeepsTheChoice() throws {
        let suite = "QualityCapTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let setting = QualityCapSetting(defaults: defaults)
        #expect(setting.cap == .auto)
        setting.cap = .p720
        #expect(QualityCapSetting(defaults: defaults).cap == .p720)
        setting.cap = .auto
        #expect(QualityCapSetting(defaults: defaults).cap == .auto)
    }
}
