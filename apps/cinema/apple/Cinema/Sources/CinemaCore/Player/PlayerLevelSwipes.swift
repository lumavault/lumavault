import Foundation

// The two levels a swipe up or down on the picture sets.
public enum PlayerLevelKind: Equatable, Sendable {
    case brightness
    case volume

    // The left half of the picture sets brightness, the right half volume.
    public init(x: Double, width: Double) {
        self = x < width / 2 ? .brightness : .volume
    }
}

// A level from 0 to 1 and which one it is, as the bar on its side of the picture shows it.
public struct PlayerLevelBar: Equatable, Sendable {
    public let kind: PlayerLevelKind
    public let level: Double

    public init(kind: PlayerLevelKind, level: Double) {
        self.kind = kind
        self.level = min(1, max(0, level))
    }
}

// Turns drags on the picture into brightness and volume levels, and says when the level bar
// shows. A drag that starts out more up or down than sideways sets the level of its half of
// the picture; any other drag does nothing, and so does one that starts at the top or bottom
// edge of the screen. The bar shows while such a drag lasts and when
// the volume changes some other way, and goes away a moment later.
public struct PlayerLevelSwipes: Equatable, Sendable {
    public private(set) var bar: PlayerLevelBar?
    // Changes each time the bar's linger starts over. The owner waits it out once per value.
    public private(set) var lingerID = 0

    private enum Drag: Equatable, Sendable {
        case none
        // This drag sets no level, whatever it does next.
        case ignored
        // The level when the drag began, and how far up it had already gone by then.
        case level(PlayerLevelKind, start: Double, startUp: Double)
    }

    private var drag = Drag.none

    public init() {}

    // A drag moved. Returns the level to set, or nil when this drag sets none. The first
    // movement decides which: startX and startY are where the finger went down on a screen
    // of this size, right and up are how far it has moved since, and currentLevel reads the
    // level the drag starts from.
    public mutating func dragChanged(
        startX: Double,
        startY: Double,
        width: Double,
        height: Double,
        right: Double,
        up: Double,
        canSwipe: Bool,
        currentLevel: (PlayerLevelKind) -> Double
    ) -> PlayerLevelBar? {
        if drag == .none {
            let margin = PlayerControlsConstants.levelSwipeEdgeMargin
            let isClearOfEdges = startY >= margin && startY <= height - margin
            if canSwipe, isClearOfEdges, abs(up) > abs(right) {
                let kind = PlayerLevelKind(x: startX, width: width)
                drag = .level(kind, start: currentLevel(kind), startUp: up)
            } else {
                drag = .ignored
            }
        }
        guard case let .level(kind, start, startUp) = drag else { return nil }
        let moved = (up - startUp) / PlayerControlsConstants.levelBarLength
        let shown = PlayerLevelBar(kind: kind, level: start + moved)
        bar = shown
        return shown
    }

    // The finger lifted. The bar lingers from now.
    public mutating func dragEnded() {
        if case .level = drag {
            lingerID += 1
        }
        drag = .none
    }

    // The drag turned out to be something else, such as a pinch. Returns the
    // level to put back, or nil when the drag had set none. The rest of the drag is ignored.
    public mutating func dragCancelled() -> PlayerLevelBar? {
        guard case let .level(kind, start, _) = drag else { return nil }
        drag = .ignored
        bar = nil
        return PlayerLevelBar(kind: kind, level: start)
    }

    // The system volume changed, as it does when a hardware volume button is pressed. Ignored
    // while a finger drags: a level drag shows its own level, and a cancelled one has just
    // put the volume back, which is reported here too.
    public mutating func volumeChanged(to level: Double) {
        guard drag == .none else { return }
        bar = PlayerLevelBar(kind: .volume, level: level)
        lingerID += 1
    }

    // The linger that started at this value passed. Ignored when the bar was shown again
    // since, or a drag is holding it up.
    public mutating func lingerElapsed(for lingerID: Int) {
        if case .level = drag { return }
        guard lingerID == self.lingerID else { return }
        bar = nil
    }
}
