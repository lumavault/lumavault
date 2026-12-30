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
    // How far down, in points, a drag on the picture must go to close the player.
    public static let closeSwipeDistance: Double = 120
    // How long, in seconds, the lock icon must be held to unlock the screen.
    public static let unlockHoldSeconds: Double = 1
    // How long the lock icon shows right after locking.
    public static let lockIconFirstShowing: Duration = .seconds(1)
    // The longest an open brightness or volume slider gets, in points. It is shorter when the
    // screen has less room between the top bar and the bottom controls.
    public static let edgeSliderMaxLength: Double = 200
}
