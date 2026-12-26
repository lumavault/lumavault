import Foundation

// The side of the picture a double tap skips from: the left side skips back, the right side
// skips forward.
public enum PlayerSkipSide: Equatable, Sendable {
    case back
    case forward
}

// Where on the picture a tap landed.
public enum PlayerTapZone: Equatable, Sendable {
    case side(PlayerSkipSide)
    case middle

    // The zone for a tap at x points from the left edge of a picture area this wide.
    public init(x: Double, width: Double) {
        let sideWidth = width * PlayerControlsConstants.skipZoneShare
        if x < sideWidth {
            self = .side(.back)
        } else if x > width - sideWidth {
            self = .side(.forward)
        } else {
            self = .middle
        }
    }
}

// What a tap on the picture does.
public enum PlayerTapOutcome: Equatable, Sendable {
    case toggleControls
    case toggleVideoFit
    case skip(PlayerSkipSide)
}

// A run of skips made by tapping one side again and again.
public struct PlayerSkipRun: Equatable, Sendable {
    public let side: PlayerSkipSide
    public let skips: Int

    // The running total the side shows.
    public var totalSeconds: Int {
        skips * Int(PlayerControlsConstants.skipIntervalMs / 1000)
    }
}

// Turns taps on the picture into what they do. A first tap shows or hides the controls at
// once. A second tap in the same zone soon after makes a double tap: on a side it starts a
// skip run, in the middle it switches between fit and fill. While a run lasts, every tap on
// a side skips again. While skipping is not possible, a tap on a side is only ever a first tap.
public struct PlayerPictureTaps: Equatable, Sendable {
    public private(set) var skipRun: PlayerSkipRun?
    // Changes on each tap. The owner waits out the quiet window once per value.
    public private(set) var tapID = 0
    // The zone of a first tap that a second tap can still make a double tap.
    private var pendingZone: PlayerTapZone?

    public init() {}

    // True while a further tap could belong to a double tap or a skip run. Such a tap must
    // reach the picture, not a control that shows under the finger.
    public var isLive: Bool {
        pendingZone != nil || skipRun != nil
    }

    // How long after the latest tap a further one still counts.
    public var quietWindow: Duration {
        skipRun == nil ? PlayerControlsConstants.doubleTapWindow : PlayerControlsConstants.skipRunWindow
    }

    public mutating func tap(in zone: PlayerTapZone, canSkip: Bool) -> PlayerTapOutcome {
        tapID += 1
        if !canSkip, zone != .middle {
            skipRun = nil
            pendingZone = zone
            return .toggleControls
        }
        if let run = skipRun {
            // A tap on the other side starts a new run there. A tap in the middle ends the run
            // and counts as a first tap.
            if case let .side(side) = zone {
                skipRun = PlayerSkipRun(side: side, skips: side == run.side ? run.skips + 1 : 1)
                return .skip(side)
            }
            skipRun = nil
        }
        guard pendingZone == zone else {
            pendingZone = zone
            return .toggleControls
        }
        pendingZone = nil
        switch zone {
        case .middle:
            return .toggleVideoFit
        case let .side(side):
            skipRun = PlayerSkipRun(side: side, skips: 1)
            return .skip(side)
        }
    }

    // The quiet window that started at this tap passed. Ignored when there was a tap since,
    // which has its own window.
    public mutating func quietWindowElapsed(for tapID: Int) {
        guard tapID == self.tapID else { return }
        pendingZone = nil
        skipRun = nil
    }
}
