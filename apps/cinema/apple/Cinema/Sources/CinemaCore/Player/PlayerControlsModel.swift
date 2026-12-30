import Foundation
import Observation

// How the picture sits in the player: whole and letterboxed, or filling the screen and cropped.
public enum PlayerVideoFit: Equatable, Sendable {
    case fit
    case fill
}

// The two sliders that open from a button at a side edge of the player.
public enum PlayerEdgeSlider: Equatable, Sendable {
    case brightness
    case volume
}

// What the iPhone and iPad player controls show, and the rules for when they show and how
// scrubbing and skipping behave. The player host feeds it and the controls read it.
@Observable
@MainActor
public final class PlayerControlsModel {
    public private(set) var positionMs: UInt64 = 0
    public private(set) var durationMs: UInt64 = 0
    public private(set) var isPlaying = false
    public private(set) var isWaitingForData = false
    public private(set) var speed = PlayerControlsConstants.normalSpeed
    public private(set) var videoFit = PlayerVideoFit.fit
    public private(set) var isPictureInPicturePossible = false
    public private(set) var isPictureInPictureActive = false
    // The size of the picture the player is showing, zero until it is known.
    public private(set) var pictureSize = CGSize.zero
    // The names of the audio tracks the viewer can switch between, empty until they load.
    public private(set) var audioTrackNames: [String] = []
    public private(set) var checkedAudioTrack: Int?
    public private(set) var subtitleMenu = SubtitleMenuRows()
    // True from when a stream is handed to the player until it is ready at its start position.
    public private(set) var isLoadingStream = false
    public private(set) var isScrubbing = false
    // Changes on each activity. The controls wait out the hide delay once per value.
    public private(set) var activityID = 0
    // True while the viewer has locked the screen: the controls stay hidden and touches do
    // nothing until the lock icon is held.
    public private(set) var isLocked = false
    // The edge slider that is grown out of its button, if any.
    public private(set) var openSlider: PlayerEdgeSlider?

    private var isShownByActivity = true
    private var isLockIconUp = false
    // True from locking until the lock icon's first showing ends or a touch takes it over.
    private var isLockIconFirstShowing = false
    private var isMenuOpen = false
    private var isSliderTouched = false
    private var isAssistiveTechnologyOn = false
    private var scrubPositionMs: UInt64 = 0
    // Where a seek under way will land, shown until the player gets there.
    private var seekTargetMs: UInt64?

    public init() {}

    public var isVisible: Bool {
        !isLocked && (isShownByActivity || isHeldOpen)
    }

    // The lock icon shows briefly after locking, and after that a tap on the locked screen
    // shows or hides it. It stays up for VoiceOver and Switch Control, which could not reach it
    // otherwise.
    public var isLockIconShown: Bool {
        isLocked && (isLockIconUp || isAssistiveTechnologyOn)
    }

    // The position to show: under the finger while scrubbing, the target of a seek under way,
    // and otherwise where the player is.
    public var shownPositionMs: UInt64 {
        if isScrubbing {
            return scrubPositionMs
        }
        return seekTargetMs ?? positionMs
    }

    // How much of the title is left after the shown position.
    public var timeLeftMs: UInt64 {
        durationMs > shownPositionMs ? durationMs - shownPositionMs : 0
    }

    // The shown position as a share of the title, from 0 to 1, and 0 while the length is unknown.
    public var progress: Double {
        guard durationMs > 0 else { return 0 }
        return min(1, Double(shownPositionMs) / Double(durationMs))
    }

    private var isHeldOpen: Bool {
        !isPlaying || isScrubbing || isMenuOpen || isSliderTouched || isAssistiveTechnologyOn
    }

    // MARK: Visibility

    // A tap, pointer movement or key press.
    public func noteActivity() {
        isShownByActivity = true
        activityID += 1
    }

    // A tap on the video hides controls that are showing, unless something holds them open.
    public func toggleVisibility() {
        if isVisible && !isHeldOpen {
            hide()
        } else {
            noteActivity()
        }
    }

    // Hides the controls, unless something holds them open.
    public func hide() {
        guard !isHeldOpen else { return }
        isShownByActivity = false
        openSlider = nil
    }

    // The hide delay that started at this activity passed. Ignored when there was activity
    // since, which has its own delay.
    public func quietDelayElapsed(for activityID: Int) {
        guard activityID == self.activityID else { return }
        isShownByActivity = false
        if !isVisible {
            openSlider = nil
        }
    }

    // MARK: Lock

    // The lock icon shows once, briefly, so the viewer sees where to unlock. A scrub under
    // way is dropped, since its bar goes away before the finger lifts.
    public func lock() {
        isLocked = true
        isScrubbing = false
        openSlider = nil
        isLockIconUp = true
        isLockIconFirstShowing = true
    }

    // The lock icon's first showing ran its time. Ignored once a touch has taken the icon over.
    public func lockIconFirstShowingElapsed() {
        guard isLockIconFirstShowing else { return }
        isLockIconFirstShowing = false
        isLockIconUp = false
    }

    // A tap on a locked screen, away from the lock icon, shows or hides the icon.
    public func toggleLockIcon() {
        guard isLocked else { return }
        isLockIconFirstShowing = false
        isLockIconUp.toggle()
    }

    // A finger on the lock icon, pointer movement or a key press on a locked screen brings
    // the icon up and keeps it up.
    public func noteLockedTouch() {
        guard isLocked else { return }
        isLockIconFirstShowing = false
        isLockIconUp = true
    }

    public func unlock() {
        guard isLocked else { return }
        isLocked = false
        isLockIconUp = false
        isLockIconFirstShowing = false
        noteActivity()
    }

    // MARK: Edge sliders

    // Opens the slider, closing the other one, or closes it when it is the open one.
    public func toggleSlider(_ slider: PlayerEdgeSlider) {
        openSlider = openSlider == slider ? nil : slider
        noteActivity()
    }

    public func closeSlider() {
        openSlider = nil
    }

    // A finger resting on an edge slider keeps the controls up.
    public func setSliderTouched(_ touched: Bool) {
        changeHold { isSliderTouched = touched }
    }

    // An open edge slider shrinks back when a menu opens.
    public func setMenuOpen(_ open: Bool) {
        if open {
            openSlider = nil
        }
        changeHold { isMenuOpen = open }
    }

    // VoiceOver or Switch Control.
    public func setAssistiveTechnologyOn(_ on: Bool) {
        changeHold { isAssistiveTechnologyOn = on }
    }

    // Controls that were held open stay up for the hide delay once nothing holds them.
    private func changeHold(_ change: () -> Void) {
        let wasHeldOpen = isHeldOpen
        change()
        if wasHeldOpen && !isHeldOpen {
            noteActivity()
        }
    }

    // MARK: Fed by the host

    public func playbackChanged(isPlaying: Bool, isWaitingForData: Bool) {
        changeHold { self.isPlaying = isPlaying }
        self.isWaitingForData = isWaitingForData
    }

    // Ignored while a stream loads or a seek is under way, so the shown position holds still.
    public func timeChanged(positionMs: UInt64, durationMs: UInt64) {
        guard !isLoadingStream, seekTargetMs == nil else { return }
        self.positionMs = positionMs
        if durationMs > 0 {
            self.durationMs = durationMs
        }
    }

    // A stream that carries on from the current one keeps the shown position and duration,
    // unless a seek was under way: the new stream starts at startMs, not where the seek was
    // going. Any other starts at startMs, with the duration the server gave or zero when it
    // gave none.
    public func streamWillLoad(continuesPlayback: Bool, startMs: UInt64, durationMs: UInt64) {
        if continuesPlayback {
            if seekTargetMs != nil {
                positionMs = startMs
            }
        } else {
            positionMs = startMs
            self.durationMs = durationMs
            // Another title starts with the edge sliders shrunk back.
            openSlider = nil
        }
        isLoadingStream = true
        seekTargetMs = nil
        changeHold { isScrubbing = false }
    }

    public func streamReady(positionMs: UInt64, durationMs: UInt64) {
        isLoadingStream = false
        self.positionMs = positionMs
        if durationMs > 0 {
            self.durationMs = durationMs
        }
    }

    public func seekStarted(toMs targetMs: UInt64) {
        seekTargetMs = targetMs
    }

    // A seek that ends after a reload began belongs to the stream being replaced.
    public func seekFinished(positionMs: UInt64) {
        guard !isLoadingStream else { return }
        seekTargetMs = nil
        self.positionMs = positionMs
    }

    public func speedChanged(_ speed: Float) {
        self.speed = speed
    }

    public func videoFitChanged(_ fit: PlayerVideoFit) {
        videoFit = fit
    }

    public func pictureInPictureChanged(isPossible: Bool, isActive: Bool) {
        isPictureInPicturePossible = isPossible
        isPictureInPictureActive = isActive
    }

    public func pictureSizeChanged(_ size: CGSize) {
        pictureSize = size
    }

    public func audioTracksChanged(names: [String], checked: Int?) {
        audioTrackNames = names
        checkedAudioTrack = checked
    }

    public func subtitleMenuChanged(_ menu: SubtitleMenuRows) {
        subtitleMenu = menu
    }

    // MARK: Scrubbing and skipping

    // False while a stream loads or the length of the title is unknown.
    public var canSeek: Bool {
        !isLoadingStream && durationMs > 0
    }

    public func beginScrub() {
        guard canSeek, !isScrubbing else { return }
        scrubPositionMs = shownPositionMs
        isScrubbing = true
        openSlider = nil
    }

    public func scrub(toMs positionMs: UInt64) {
        guard isScrubbing else { return }
        scrubPositionMs = min(positionMs, durationMs)
    }

    // Returns the one position to seek to, or nil when the scrub was dropped by a reload.
    public func endScrub() -> UInt64? {
        guard isScrubbing else { return nil }
        let targetMs = scrubPositionMs
        changeHold { isScrubbing = false }
        return targetMs
    }

    // The position a seek may go to, kept inside the title, or nil while a stream loads.
    public func seekTarget(forMs positionMs: UInt64) -> UInt64? {
        guard canSeek else { return nil }
        return min(positionMs, durationMs)
    }

    // Skips add up: a skip made while a seek is under way starts from where that seek lands.
    public func skipTarget(byMs deltaMs: Int64) -> UInt64? {
        guard canSeek else { return nil }
        let targetMs = Int64(clamping: seekTargetMs ?? positionMs) + deltaMs
        return min(UInt64(max(0, targetMs)), durationMs)
    }
}
