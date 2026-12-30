import CinemaCore
import Testing

@Suite
struct PlayerLevelSwipesTests {
    private let length = PlayerControlsConstants.levelBarLength

    // A drag that began at x and y on a screen 400 points wide and 800 tall and has moved
    // this far.
    private func drag(
        _ swipes: inout PlayerLevelSwipes,
        fromX x: Double = 300,
        fromY y: Double = 400,
        right: Double = 0,
        up: Double,
        canSwipe: Bool = true,
        level: Double = 0.5
    ) -> PlayerLevelBar? {
        swipes.dragChanged(
            startX: x,
            startY: y,
            width: 400,
            height: 800,
            right: right,
            up: up,
            canSwipe: canSwipe
        ) { _ in level }
    }

    @Test func theLeftHalfIsBrightnessAndTheRightHalfIsVolume() {
        #expect(PlayerLevelKind(x: 10, width: 400) == .brightness)
        #expect(PlayerLevelKind(x: 199, width: 400) == .brightness)
        #expect(PlayerLevelKind(x: 200, width: 400) == .volume)
        #expect(PlayerLevelKind(x: 390, width: 400) == .volume)
    }

    @Test func aSwipeUpRaisesTheLevelOfItsHalf() {
        var swipes = PlayerLevelSwipes()
        #expect(drag(&swipes, fromX: 300, up: 10) == PlayerLevelBar(kind: .volume, level: 0.5))
        let bar = drag(&swipes, fromX: 300, up: 10 + length / 4)
        #expect(bar == PlayerLevelBar(kind: .volume, level: 0.75))
        #expect(swipes.bar == bar)

        var left = PlayerLevelSwipes()
        _ = drag(&left, fromX: 100, up: 10)
        #expect(drag(&left, fromX: 100, up: 10 + length / 4)?.kind == .brightness)
    }

    @Test func aSwipeDownLowersTheLevel() {
        var swipes = PlayerLevelSwipes()
        _ = drag(&swipes, up: -10)
        #expect(drag(&swipes, up: -10 - length / 4)?.level == 0.25)
    }

    @Test func theLevelStopsAtEmptyAndFull() {
        var swipes = PlayerLevelSwipes()
        _ = drag(&swipes, up: 10)
        #expect(drag(&swipes, up: length * 3)?.level == 1)
        #expect(drag(&swipes, up: -length * 3)?.level == 0)
    }

    @Test func theLevelIsReadOnceWhenTheSwipeBegins() {
        var swipes = PlayerLevelSwipes()
        _ = drag(&swipes, up: 10, level: 0.5)
        // The system reports its own level late and in steps. The swipe does not follow it.
        #expect(drag(&swipes, up: 10 + length / 4, level: 0.9)?.level == 0.75)
    }

    @Test func aSidewaysDragSetsNoLevelEvenIfItTurns() {
        var swipes = PlayerLevelSwipes()
        #expect(drag(&swipes, right: 12, up: 3) == nil)
        #expect(drag(&swipes, right: 12, up: 80) == nil)
        #expect(swipes.bar == nil)
        swipes.dragEnded()
        #expect(drag(&swipes, up: 10) != nil)
    }

    @Test func aSwipeDoesNothingWhileItCannot() {
        var swipes = PlayerLevelSwipes()
        #expect(drag(&swipes, up: 10, canSwipe: false) == nil)
        // A lock that lifts in the middle of a drag does not turn it into a swipe.
        #expect(drag(&swipes, up: 60, canSwipe: true) == nil)
        #expect(swipes.bar == nil)
    }

    @Test func aSwipeFromTheTopOrBottomEdgeBelongsToTheSystem() {
        let margin = PlayerControlsConstants.levelSwipeEdgeMargin
        var swipes = PlayerLevelSwipes()
        #expect(drag(&swipes, fromY: 800 - margin + 1, up: 10) == nil)
        #expect(drag(&swipes, fromY: 800 - margin + 1, up: 90) == nil)
        swipes.dragEnded()
        #expect(drag(&swipes, fromY: margin - 1, up: -10) == nil)
        swipes.dragEnded()
        #expect(swipes.bar == nil)
        #expect(drag(&swipes, fromY: margin, up: -10) != nil)
    }

    @Test func theBarLingersAfterTheFingerLiftsThenGoes() {
        var swipes = PlayerLevelSwipes()
        let before = swipes.lingerID
        _ = drag(&swipes, up: 10)
        // An older linger that runs out during the swipe leaves the bar up.
        swipes.lingerElapsed(for: swipes.lingerID)
        #expect(swipes.bar != nil)
        swipes.dragEnded()
        #expect(swipes.lingerID != before)
        #expect(swipes.bar != nil)
        swipes.lingerElapsed(for: swipes.lingerID)
        #expect(swipes.bar == nil)
    }

    @Test func aNewSwipeKeepsTheBarPastTheOldLinger() {
        var swipes = PlayerLevelSwipes()
        _ = drag(&swipes, up: 10)
        swipes.dragEnded()
        let oldLinger = swipes.lingerID
        swipes.volumeChanged(to: 0.6)
        swipes.lingerElapsed(for: oldLinger)
        #expect(swipes.bar == PlayerLevelBar(kind: .volume, level: 0.6))
    }

    @Test func aHardwareVolumeChangeShowsTheVolumeBar() {
        var swipes = PlayerLevelSwipes()
        swipes.volumeChanged(to: 0.4)
        #expect(swipes.bar == PlayerLevelBar(kind: .volume, level: 0.4))
        swipes.lingerElapsed(for: swipes.lingerID)
        #expect(swipes.bar == nil)
    }

    @Test func aVolumeChangeDuringASwipeLeavesTheSwipesBar() {
        var swipes = PlayerLevelSwipes()
        _ = drag(&swipes, fromX: 100, up: 10)
        let linger = swipes.lingerID
        swipes.volumeChanged(to: 0.9)
        #expect(swipes.bar == PlayerLevelBar(kind: .brightness, level: 0.5))
        #expect(swipes.lingerID == linger)
    }

    @Test func aCancelledSwipeGivesBackTheStartingLevel() {
        var swipes = PlayerLevelSwipes()
        _ = drag(&swipes, up: 10, level: 0.3)
        _ = drag(&swipes, up: 50, level: 0.3)
        #expect(swipes.dragCancelled() == PlayerLevelBar(kind: .volume, level: 0.3))
        #expect(swipes.bar == nil)
        // The volume going back is reported, and does not bring the bar up again.
        swipes.volumeChanged(to: 0.3)
        #expect(swipes.bar == nil)
        // The rest of the drag sets nothing.
        #expect(drag(&swipes, up: 90) == nil)
        #expect(swipes.dragCancelled() == nil)
    }
}
