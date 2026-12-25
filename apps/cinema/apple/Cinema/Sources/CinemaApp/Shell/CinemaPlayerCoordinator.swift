import CinemaCore
import Foundation
import Observation

// Shell-level player coordinator that survives fullScreenCover dismissal while Picture-in-Picture
// is active and restores the full-screen cover when the user returns from PiP.
@Observable
@MainActor
public final class CinemaPlayerCoordinator {
    public private(set) var target: PlaybackTarget?
    // True when the target plays from its start instead of the saved resume point.
    public private(set) var startsFromBeginning = false
    public var isFullScreenPresented = false
    public var isPictureInPictureActive = false

    // Retained by the shell so AVPlayer and PiP stay alive during fullScreenCover dismissal.
    @ObservationIgnored public var retainedPlaybackObject: AnyObject?
    private var pendingPiPRestoreCompletion: ((Bool) -> Void)?
    // True while the player screen is on screen.
    private var isPlayerScreenShown = false
    private weak var router: CinemaRouter?

    public init(router: CinemaRouter? = nil) {
        self.router = router
    }

    public func attach(router: CinemaRouter) {
        self.router = router
    }

    public func start(target newTarget: PlaybackTarget, fromBeginning: Bool = false) {
        if target == newTarget && isFullScreenPresented {
            return
        }
        if target != newTarget || fromBeginning {
            // Another title, or the same one from its start, replaces a player kept for Picture
            // in Picture. Closing that player saves its progress and takes its small window away.
            let replaced = retainedPlaybackObject
            retainedPlaybackObject = nil
            isPictureInPictureActive = false
            #if os(iOS)
            (replaced as? AVPlayerHostController)?.close()
            #endif
        } else if isPictureInPictureActive {
            // The title in the small window returns to the full player.
            #if os(iOS)
            (retainedPlaybackObject as? AVPlayerHostController)?.returnFromPictureInPicture()
            #endif
        }
        target = newTarget
        startsFromBeginning = fromBeginning
        isFullScreenPresented = true
    }

    public func replaceTarget(_ nextTarget: PlaybackTarget) {
        target = nextTarget
        startsFromBeginning = false
        // The router follows too, so a restore from Picture in Picture opens the episode now
        // playing and not the one the player was started with.
        #if os(iOS)
        router?.activePlayback = nextTarget
        #endif
    }

    public func didStartPictureInPicture() {
        isPictureInPictureActive = true
        isFullScreenPresented = false
        router?.hidePlayerUIForPictureInPicture()
    }

    // Brings the full player back for the title kept in the small window.
    public func presentFullPlayer() {
        isFullScreenPresented = true
        router?.presentExistingPlayer()
    }

    // The restore is done once the player screen is on screen, which it may already be. A
    // screen still on its way out for the small window does not count.
    public func requestRestoreFromPictureInPicture(completion: @escaping (Bool) -> Void) {
        if isPlayerScreenShown && isFullScreenPresented {
            completion(true)
            return
        }
        pendingPiPRestoreCompletion = completion
        presentFullPlayer()
    }

    public func playerScreenAppeared() {
        isPlayerScreenShown = true
        guard let completion = pendingPiPRestoreCompletion else {
            return
        }
        pendingPiPRestoreCompletion = nil
        completion(true)
    }

    public func playerScreenDisappeared() {
        isPlayerScreenShown = false
    }

    public func didRestoreFromPictureInPicture() {
        isPictureInPictureActive = false
    }

    public func endPlayback() {
        clearPlayer()
        router?.finishPlayback()
    }

    // Leaves the player at once, before the closing title's progress is saved. Only the player
    // now retained can do this, so a close that arrives late never closes a title started since.
    public func playerClosed(_ player: AnyObject) {
        guard retainedPlaybackObject === player else { return }
        clearPlayer()
        // The screens behind reload in progressSaved, not here, so they show the new position.
        router?.isPlayerPresented = false
        router?.activePlayback = nil
    }

    // Reloads the screens behind the player once a closed title's progress is saved, or the
    // save failed. It changes nothing else, so a title started since is left alone.
    public func progressSaved() {
        router?.noteTitleStateChanged()
    }

    private func clearPlayer() {
        if let completion = pendingPiPRestoreCompletion {
            pendingPiPRestoreCompletion = nil
            completion(false)
        }
        isPictureInPictureActive = false
        isFullScreenPresented = false
        retainedPlaybackObject = nil
        target = nil
        startsFromBeginning = false
    }
}
