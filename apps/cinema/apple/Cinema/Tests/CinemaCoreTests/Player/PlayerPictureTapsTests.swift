import CinemaCore
import Testing

@Suite
struct PlayerPictureTapsTests {
    private let back = PlayerTapZone.side(.back)
    private let forward = PlayerTapZone.side(.forward)

    @Test func theSidesAreTheOuterThirdsOfThePicture() {
        #expect(PlayerTapZone(x: 10, width: 300) == .side(.back))
        #expect(PlayerTapZone(x: 99, width: 300) == .side(.back))
        #expect(PlayerTapZone(x: 150, width: 300) == .middle)
        #expect(PlayerTapZone(x: 201, width: 300) == .side(.forward))
        #expect(PlayerTapZone(x: 290, width: 300) == .side(.forward))
    }

    @Test func aSingleTapTogglesTheControlsAndStartsNoRun() {
        var taps = PlayerPictureTaps()
        #expect(taps.tap(in: forward, canSkip: true) == .toggleControls)
        #expect(taps.skipRun == nil)
        #expect(taps.isLive)
        taps.quietWindowElapsed(for: taps.tapID)
        #expect(!taps.isLive)
        // A tap after the window is a first tap again.
        #expect(taps.tap(in: forward, canSkip: true) == .toggleControls)
    }

    @Test func aDoubleTapOnASideSkipsThatWay() {
        var taps = PlayerPictureTaps()
        _ = taps.tap(in: forward, canSkip: true)
        #expect(taps.tap(in: forward, canSkip: true) == .skip(.forward))
        #expect(taps.skipRun?.side == .forward)
        #expect(taps.skipRun?.totalSeconds == 10)

        taps = PlayerPictureTaps()
        _ = taps.tap(in: back, canSkip: true)
        #expect(taps.tap(in: back, canSkip: true) == .skip(.back))
        #expect(taps.skipRun?.side == .back)
    }

    @Test func fourQuickTapsSkipThreeTimesAndCountTenTwentyThirty() {
        var taps = PlayerPictureTaps()
        var outcomes: [PlayerTapOutcome] = []
        var totals: [Int?] = []
        for _ in 0..<4 {
            outcomes.append(taps.tap(in: forward, canSkip: true))
            totals.append(taps.skipRun?.totalSeconds)
        }
        #expect(outcomes == [.toggleControls, .skip(.forward), .skip(.forward), .skip(.forward)])
        #expect(totals == [nil, 10, 20, 30])
    }

    @Test func theRunEndsAfterAQuietWindowAndTheNextStartsFromTen() {
        var taps = PlayerPictureTaps()
        for _ in 0..<3 {
            _ = taps.tap(in: back, canSkip: true)
        }
        #expect(taps.skipRun?.totalSeconds == 20)
        taps.quietWindowElapsed(for: taps.tapID)
        #expect(taps.skipRun == nil)
        #expect(!taps.isLive)

        #expect(taps.tap(in: back, canSkip: true) == .toggleControls)
        #expect(taps.tap(in: back, canSkip: true) == .skip(.back))
        #expect(taps.skipRun?.totalSeconds == 10)
    }

    @Test func aWindowFromBeforeTheLatestTapEndsNothing() {
        var taps = PlayerPictureTaps()
        _ = taps.tap(in: forward, canSkip: true)
        _ = taps.tap(in: forward, canSkip: true)
        let earlier = taps.tapID
        _ = taps.tap(in: forward, canSkip: true)
        taps.quietWindowElapsed(for: earlier)
        #expect(taps.skipRun?.totalSeconds == 20)
    }

    @Test func theWindowIsLongerDuringARun() {
        var taps = PlayerPictureTaps()
        _ = taps.tap(in: forward, canSkip: true)
        #expect(taps.quietWindow == PlayerControlsConstants.doubleTapWindow)
        _ = taps.tap(in: forward, canSkip: true)
        #expect(taps.quietWindow == PlayerControlsConstants.skipRunWindow)
    }

    @Test func aTapOnTheOtherSideDuringARunStartsARunThere() {
        var taps = PlayerPictureTaps()
        for _ in 0..<3 {
            _ = taps.tap(in: forward, canSkip: true)
        }
        #expect(taps.tap(in: back, canSkip: true) == .skip(.back))
        #expect(taps.skipRun?.side == .back)
        #expect(taps.skipRun?.totalSeconds == 10)
    }

    @Test func aTapInTheMiddleEndsARunAndCountsAsAFirstTap() {
        var taps = PlayerPictureTaps()
        _ = taps.tap(in: forward, canSkip: true)
        _ = taps.tap(in: forward, canSkip: true)
        #expect(taps.tap(in: .middle, canSkip: true) == .toggleControls)
        #expect(taps.skipRun == nil)
        #expect(taps.tap(in: .middle, canSkip: true) == .toggleVideoFit)
    }

    @Test func tapsOnASideOnlyToggleTheControlsWhileSkippingIsNotPossible() {
        var taps = PlayerPictureTaps()
        #expect(taps.tap(in: forward, canSkip: false) == .toggleControls)
        #expect(taps.tap(in: forward, canSkip: false) == .toggleControls)
        #expect(taps.skipRun == nil)
        // The middle keeps its double tap.
        #expect(taps.tap(in: .middle, canSkip: false) == .toggleControls)
        #expect(taps.tap(in: .middle, canSkip: false) == .toggleVideoFit)
    }

    @Test func aRunEndsWhenSkippingStopsBeingPossible() {
        var taps = PlayerPictureTaps()
        _ = taps.tap(in: forward, canSkip: true)
        _ = taps.tap(in: forward, canSkip: true)
        #expect(taps.tap(in: forward, canSkip: false) == .toggleControls)
        #expect(taps.skipRun == nil)
    }

    @Test func aDoubleTapInTheMiddleSwitchesFitAndFill() {
        var taps = PlayerPictureTaps()
        #expect(taps.tap(in: .middle, canSkip: true) == .toggleControls)
        #expect(taps.tap(in: .middle, canSkip: true) == .toggleVideoFit)
        #expect(taps.skipRun == nil)
        #expect(!taps.isLive)
    }

    @Test func twoQuickTapsInDifferentZonesAreTwoSingleTaps() {
        var taps = PlayerPictureTaps()
        #expect(taps.tap(in: back, canSkip: true) == .toggleControls)
        #expect(taps.tap(in: forward, canSkip: true) == .toggleControls)
        #expect(taps.skipRun == nil)
        #expect(taps.tap(in: forward, canSkip: true) == .skip(.forward))
    }
}
