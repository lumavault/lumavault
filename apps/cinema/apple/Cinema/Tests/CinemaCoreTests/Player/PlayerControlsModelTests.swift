import CinemaCore
import Testing

@Suite
@MainActor
struct PlayerControlsModelTests {
    // A model with a title playing at one minute of ten.
    private func playingModel() -> PlayerControlsModel {
        let model = PlayerControlsModel()
        model.streamWillLoad(continuesPlayback: false, startMs: 60_000, durationMs: 0)
        model.streamReady(positionMs: 60_000, durationMs: 600_000)
        model.playbackChanged(isPlaying: true, isWaitingForData: false)
        return model
    }

    // MARK: Visibility

    @Test func controlsHideAfterAQuietDelayWhilePlaying() {
        let model = playingModel()
        #expect(model.isVisible)
        model.quietDelayElapsed(for: model.activityID)
        #expect(!model.isVisible)
    }

    @Test func activityShowsTheControlsAndRestartsTheDelay() {
        let model = playingModel()
        model.quietDelayElapsed(for: model.activityID)
        let before = model.activityID
        model.noteActivity()
        #expect(model.isVisible)
        #expect(model.activityID != before)
    }

    @Test func hideTakesTheControlsDownUnlessTheyAreHeldOpen() {
        let model = playingModel()
        model.hide()
        #expect(!model.isVisible)

        model.noteActivity()
        model.playbackChanged(isPlaying: false, isWaitingForData: false)
        model.hide()
        #expect(model.isVisible)
    }

    @Test func aDelayFromBeforeTheLatestActivityHidesNothing() {
        let model = playingModel()
        let earlier = model.activityID
        model.noteActivity()
        model.quietDelayElapsed(for: earlier)
        #expect(model.isVisible)
    }

    @Test func aTapHidesShowingControlsAndShowsHiddenOnes() {
        let model = playingModel()
        model.toggleVisibility()
        #expect(!model.isVisible)
        model.toggleVisibility()
        #expect(model.isVisible)
    }

    @Test func controlsStayUpWhilePaused() {
        let model = playingModel()
        model.playbackChanged(isPlaying: false, isWaitingForData: false)
        model.quietDelayElapsed(for: model.activityID)
        #expect(model.isVisible)
        model.toggleVisibility()
        #expect(model.isVisible)
    }

    @Test func controlsStayUpWhileScrubbing() {
        let model = playingModel()
        model.beginScrub()
        model.quietDelayElapsed(for: model.activityID)
        #expect(model.isVisible)
    }

    @Test func controlsStayUpWhileAMenuIsOpen() {
        let model = playingModel()
        model.setMenuOpen(true)
        model.quietDelayElapsed(for: model.activityID)
        #expect(model.isVisible)
    }

    @Test func controlsStayUpWhileVoiceOverOrSwitchControlIsOn() {
        let model = playingModel()
        model.setAssistiveTechnologyOn(true)
        model.quietDelayElapsed(for: model.activityID)
        #expect(model.isVisible)
    }

    @Test func controlsHeldOpenStayForTheDelayOnceReleased() {
        let model = playingModel()
        model.playbackChanged(isPlaying: false, isWaitingForData: false)
        model.quietDelayElapsed(for: model.activityID)
        let before = model.activityID
        model.playbackChanged(isPlaying: true, isWaitingForData: false)
        #expect(model.isVisible)
        #expect(model.activityID != before)
        model.quietDelayElapsed(for: model.activityID)
        #expect(!model.isVisible)
    }

    // MARK: Lock

    @Test func lockingHidesTheControlsEvenWhilePaused() {
        let model = playingModel()
        model.playbackChanged(isPlaying: false, isWaitingForData: false)
        model.lock()
        #expect(model.isLocked)
        #expect(!model.isVisible)
        model.noteActivity()
        model.toggleVisibility()
        #expect(!model.isVisible)
    }

    @Test func theLockIconShowsBrieflyAfterLocking() {
        let model = playingModel()
        model.lock()
        #expect(model.isLockIconShown)
        model.lockIconFirstShowingElapsed()
        #expect(!model.isLockIconShown)
        #expect(!model.isVisible)
    }

    @Test func aTapShowsAndHidesTheLockIcon() {
        let model = playingModel()
        model.lock()
        model.lockIconFirstShowingElapsed()
        model.toggleLockIcon()
        #expect(model.isLockIconShown)
        model.quietDelayElapsed(for: model.activityID)
        #expect(model.isLockIconShown)
        model.toggleLockIcon()
        #expect(!model.isLockIconShown)
        #expect(!model.isVisible)
    }

    @Test func aTapDuringTheFirstShowingHidesTheLockIconForGood() {
        let model = playingModel()
        model.lock()
        model.toggleLockIcon()
        #expect(!model.isLockIconShown)
        model.toggleLockIcon()
        model.lockIconFirstShowingElapsed()
        #expect(model.isLockIconShown)
    }

    @Test func aFingerOnTheLockIconKeepsItUpPastItsFirstShowing() {
        let model = playingModel()
        model.lock()
        model.noteLockedTouch()
        model.lockIconFirstShowingElapsed()
        #expect(model.isLockIconShown)
    }

    @Test func theLockIconStaysUpForAssistiveTechnology() {
        let model = playingModel()
        model.setAssistiveTechnologyOn(true)
        model.lock()
        model.lockIconFirstShowingElapsed()
        model.toggleLockIcon()
        #expect(model.isLockIconShown)
        #expect(!model.isVisible)
    }

    @Test func unlockingShowsTheControlsAndDropsTheLockIcon() {
        let model = playingModel()
        model.lock()
        model.unlock()
        #expect(!model.isLocked)
        #expect(!model.isLockIconShown)
        #expect(model.isVisible)
    }

    @Test func aTouchOnAnUnlockedScreenShowsNoLockIcon() {
        let model = playingModel()
        model.toggleLockIcon()
        model.noteLockedTouch()
        #expect(!model.isLockIconShown)
    }

    @Test func lockingDropsAScrubUnderWay() {
        let model = playingModel()
        model.beginScrub()
        model.scrub(toMs: 300_000)
        model.lock()
        #expect(!model.isScrubbing)
        #expect(model.endScrub() == nil)
        model.unlock()
        model.quietDelayElapsed(for: model.activityID)
        #expect(!model.isVisible)
    }

    // MARK: Edge sliders

    @Test func aSliderButtonOpensItsSliderAndClosesTheOther() {
        let model = playingModel()
        model.toggleSlider(.brightness)
        #expect(model.openSlider == .brightness)
        model.toggleSlider(.volume)
        #expect(model.openSlider == .volume)
        model.toggleSlider(.volume)
        #expect(model.openSlider == nil)
    }

    @Test func anOpenSliderClosesWhenTheControlsHide() {
        let model = playingModel()
        model.toggleSlider(.volume)
        model.quietDelayElapsed(for: model.activityID)
        #expect(model.openSlider == nil)

        model.noteActivity()
        model.toggleSlider(.brightness)
        model.toggleVisibility()
        #expect(model.openSlider == nil)
    }

    @Test func anOpenSliderStaysWhileThePausedControlsStayUp() {
        let model = playingModel()
        model.playbackChanged(isPlaying: false, isWaitingForData: false)
        model.toggleSlider(.brightness)
        model.quietDelayElapsed(for: model.activityID)
        #expect(model.openSlider == .brightness)
        model.closeSlider()
        #expect(model.openSlider == nil)
    }

    @Test func anOpenSliderClosesWhenAMenuOpensOrAScrubBegins() {
        let model = playingModel()
        model.toggleSlider(.volume)
        model.setMenuOpen(true)
        #expect(model.openSlider == nil)
        model.setMenuOpen(false)

        model.toggleSlider(.brightness)
        model.beginScrub()
        #expect(model.openSlider == nil)
    }

    @Test func aFingerOnASliderKeepsTheControlsUp() {
        let model = playingModel()
        model.toggleSlider(.brightness)
        model.setSliderTouched(true)
        model.quietDelayElapsed(for: model.activityID)
        #expect(model.isVisible)
        #expect(model.openSlider == .brightness)
        model.setSliderTouched(false)
        model.quietDelayElapsed(for: model.activityID)
        #expect(!model.isVisible)
    }

    @Test func anotherTitleStartsWithTheSlidersClosed() {
        let model = playingModel()
        model.toggleSlider(.volume)
        model.streamWillLoad(continuesPlayback: false, startMs: 0, durationMs: 0)
        #expect(model.openSlider == nil)
    }

    @Test func lockingClosesAnOpenSlider() {
        let model = playingModel()
        model.toggleSlider(.volume)
        model.lock()
        #expect(model.openSlider == nil)
    }

    // MARK: Scrubbing

    @Test func theShownTimeFollowsTheFingerWhileScrubbing() {
        let model = playingModel()
        model.beginScrub()
        #expect(model.shownPositionMs == 60_000)
        model.scrub(toMs: 200_000)
        model.timeChanged(positionMs: 61_000, durationMs: 600_000)
        #expect(model.shownPositionMs == 200_000)
        #expect(model.positionMs == 61_000)
    }

    @Test func liftingTheFingerYieldsOneSeek() {
        let model = playingModel()
        model.beginScrub()
        model.scrub(toMs: 200_000)
        model.scrub(toMs: 300_000)
        #expect(model.endScrub() == 300_000)
        #expect(model.endScrub() == nil)
        #expect(!model.isScrubbing)
    }

    @Test func aScrubStaysInsideTheTitle() {
        let model = playingModel()
        model.beginScrub()
        model.scrub(toMs: 900_000)
        #expect(model.endScrub() == 600_000)
    }

    @Test func theShownTimeStaysAtASeekTargetUntilThePlayerGetsThere() {
        let model = playingModel()
        model.seekStarted(toMs: 300_000)
        model.timeChanged(positionMs: 61_000, durationMs: 600_000)
        #expect(model.shownPositionMs == 300_000)
        model.seekFinished(positionMs: 299_500)
        #expect(model.shownPositionMs == 299_500)
    }

    @Test func skipsAddUpAndStayInsideTheTitle() {
        let model = playingModel()
        #expect(model.skipTarget(byMs: 10_000) == 70_000)
        model.seekStarted(toMs: 70_000)
        #expect(model.skipTarget(byMs: 10_000) == 80_000)
        #expect(model.skipTarget(byMs: -100_000) == 0)
        #expect(model.skipTarget(byMs: 900_000) == 600_000)
    }

    // MARK: Reload hold

    @Test func theShownPositionHoldsStillDuringAReload() {
        let model = playingModel()
        model.timeChanged(positionMs: 125_000, durationMs: 600_000)
        model.streamWillLoad(continuesPlayback: true, startMs: 124_600, durationMs: 0)
        model.timeChanged(positionMs: 0, durationMs: 0)
        #expect(model.shownPositionMs == 125_000)
        #expect(model.durationMs == 600_000)
        model.streamReady(positionMs: 124_800, durationMs: 600_000)
        #expect(model.shownPositionMs == 124_800)
        #expect(!model.isLoadingStream)
    }

    @Test func aReloadDuringASeekHoldsWhereTheNewStreamStarts() {
        let model = playingModel()
        model.seekStarted(toMs: 300_000)
        model.streamWillLoad(continuesPlayback: true, startMs: 60_500, durationMs: 0)
        #expect(model.shownPositionMs == 60_500)
        #expect(model.durationMs == 600_000)
    }

    @Test func aSeekThatEndsDuringAReloadDoesNotMoveTheHeldPosition() {
        let model = playingModel()
        model.seekStarted(toMs: 300_000)
        model.streamWillLoad(continuesPlayback: true, startMs: 60_500, durationMs: 0)
        model.seekFinished(positionMs: 300_000)
        #expect(model.shownPositionMs == 60_500)
    }

    @Test func skipAndScrubDoNothingUntilTheNewStreamIsReady() {
        let model = playingModel()
        model.streamWillLoad(continuesPlayback: true, startMs: 60_000, durationMs: 0)
        #expect(model.skipTarget(byMs: 10_000) == nil)
        #expect(model.seekTarget(forMs: 200_000) == nil)
        model.beginScrub()
        model.scrub(toMs: 200_000)
        #expect(!model.isScrubbing)
        #expect(model.endScrub() == nil)
        #expect(model.shownPositionMs == 60_000)

        model.streamReady(positionMs: 60_000, durationMs: 600_000)
        #expect(model.skipTarget(byMs: 10_000) == 70_000)
        #expect(model.seekTarget(forMs: 200_000) == 200_000)
    }

    @Test func aReloadDropsAScrubUnderWay() {
        let model = playingModel()
        model.beginScrub()
        model.scrub(toMs: 200_000)
        model.streamWillLoad(continuesPlayback: true, startMs: 60_000, durationMs: 0)
        #expect(model.endScrub() == nil)
        #expect(model.shownPositionMs == 60_000)
    }

    @Test func timeLeftAndProgressFollowTheShownPosition() {
        let model = playingModel()
        #expect(model.timeLeftMs == 540_000)
        #expect(model.progress == 0.1)

        model.beginScrub()
        model.scrub(toMs: 300_000)
        #expect(model.timeLeftMs == 300_000)
        #expect(model.progress == 0.5)
    }

    @Test func aTitleOfUnknownLengthShowsNoProgress() {
        let model = PlayerControlsModel()
        model.streamWillLoad(continuesPlayback: false, startMs: 5_000, durationMs: 0)
        #expect(model.timeLeftMs == 0)
        #expect(model.progress == 0)
    }

    @Test func aNewTitleStartsAtItsOwnPosition() {
        let model = playingModel()
        model.streamWillLoad(continuesPlayback: false, startMs: 5_000, durationMs: 900_000)
        #expect(model.shownPositionMs == 5_000)
        #expect(model.durationMs == 900_000)
        #expect(model.skipTarget(byMs: 10_000) == nil)
    }
}
