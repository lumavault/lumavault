import CinemaCore
import Foundation
import Observation

// Shell-level player coordinator that survives fullScreenCover dismissal while Picture-in-Picture
// is active and restores the full-screen cover when the user returns from PiP.
@Observable
@MainActor
public final class CinemaPlayerCoordinator {
    public private(set) var target: PlaybackTarget?
    public var isFullScreenPresented = false
    public var isPictureInPictureActive = false

    // Retained by the shell so AVPlayer and PiP stay alive during fullScreenCover dismissal.
    @ObservationIgnored public var retainedPlaybackObject: AnyObject?
    private var pendingPiPRestoreCompletion: ((Bool) -> Void)?
    private weak var router: CinemaRouter?

    public init(router: CinemaRouter? = nil) {
        self.router = router
    }

    public func attach(router: CinemaRouter) {
        self.router = router
    }

    public func start(target newTarget: PlaybackTarget) {
        if target == newTarget && isFullScreenPresented {
            return
        }
        if target != newTarget {
            retainedPlaybackObject = nil
            isPictureInPictureActive = false
        }
        target = newTarget
        isFullScreenPresented = true
    }

    public func replaceTarget(_ nextTarget: PlaybackTarget) {
        target = nextTarget
    }

    public func didStartPictureInPicture() {
        isPictureInPictureActive = true
        isFullScreenPresented = false
        router?.hidePlayerUIForPictureInPicture()
    }

    public func requestRestoreFromPictureInPicture(completion: @escaping (Bool) -> Void) {
        pendingPiPRestoreCompletion = completion
        isPictureInPictureActive = false
        isFullScreenPresented = true
        router?.presentExistingPlayer()
    }

    public func completePendingPictureInPictureRestoreIfNeeded() {
        guard let completion = pendingPiPRestoreCompletion else {
            return
        }
        pendingPiPRestoreCompletion = nil
        completion(true)
    }

    public func didStopPictureInPicture(restoredUI: Bool) {
        isPictureInPictureActive = false
        if !restoredUI && !isFullScreenPresented {
            endPlayback()
        }
    }

    public func endPlayback() {
        if let completion = pendingPiPRestoreCompletion {
            pendingPiPRestoreCompletion = nil
            completion(false)
        }
        isPictureInPictureActive = false
        isFullScreenPresented = false
        retainedPlaybackObject = nil
        target = nil
        router?.finishPlayback()
    }
}
