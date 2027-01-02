// Decides when the update screen replaces the app. It waits for an open player to close, then
// stays, so playing a download from the update screen does not bring the full app back.
@MainActor
public final class UpdateGate {
    public private(set) var isShown = false

    public init() {}

    public func showsUpdate(needsUpdate: Bool, isPlaying: Bool) -> Bool {
        if !needsUpdate {
            isShown = false
        } else if !isPlaying {
            isShown = true
        }
        return isShown
    }
}
