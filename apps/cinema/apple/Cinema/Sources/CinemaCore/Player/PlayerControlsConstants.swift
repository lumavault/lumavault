import Foundation

public enum PlayerControlsConstants {
    // How long the controls stay up with nothing happening while a title plays. The web player
    // uses the same delay.
    public static let hideDelay: Duration = .seconds(3)
    public static let normalSpeed: Float = 1
    // The speeds the Speed menu offers. The web player offers the same ones.
    public static let speeds: [Float] = [0.5, 0.75, 1, 1.25, 1.5, 2]
    // The width and height, in points, of a button in the menu row.
    public static let menuButtonSize: Double = 40
    // How far a skip button, an arrow key or one VoiceOver step of the scrubber moves. The web
    // player skips by the same amount.
    public static let skipIntervalMs: Int64 = 10_000
    // Where the system draws captions while the controls cover the bottom of the picture, as
    // a share of the picture's height from its top.
    public static let liftedCaptionLinePercent = 58
    // Two taps on the picture this close together are a double tap.
    public static let doubleTapWindow: Duration = .milliseconds(300)
    // The share of the picture's width, at each side, where a double tap skips.
    public static let skipZoneShare: Double = 1.0 / 3.0
    // How long after a skip tap another tap on a side still adds to the run. The running
    // total fades when it passes.
    public static let skipRunWindow: Duration = .milliseconds(800)
    // How long, in seconds, the lock icon must be held to unlock the screen.
    public static let unlockHoldSeconds: Double = 1
    // How long the lock icon shows right after locking.
    public static let lockIconFirstShowing: Duration = .seconds(1)
    // How far, in points, a finger must move on the picture before it counts as a swipe.
    public static let levelSwipeMinimumDistance: Double = 10
    // A swipe that starts this close, in points, to the top or bottom of the screen sets no
    // level. Those edges belong to the system: the swipe home, notifications, Control Center.
    public static let levelSwipeEdgeMargin: Double = 32
    // The height, in points, of the brightness and volume bars. A swipe this long takes a
    // level from empty to full, so the top of the fill moves with the finger.
    public static let levelBarLength: Double = 160
    // How long a level bar stays after the finger lifts or the volume last changed.
    public static let levelBarLinger: Duration = .seconds(1)
}
