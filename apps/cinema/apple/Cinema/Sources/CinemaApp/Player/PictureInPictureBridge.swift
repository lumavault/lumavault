#if os(iOS)
import AVKit

// Runs the system's Picture in Picture on the host's player layer and reports what it does.
// The host owns it, so the small window outlives the full player screen.
@MainActor
final class PictureInPictureBridge: NSObject, @preconcurrency AVPictureInPictureControllerDelegate {
    // Called when Picture in Picture becomes possible or not, starts, fails to start or stops.
    var onStateChange: (() -> Void)?
    // Called once the small window is up.
    var onStart: (() -> Void)?
    // Called when the viewer asks for the full player back. The handler is given true once the
    // picture is on screen again.
    var onRestore: ((@escaping (Bool) -> Void) -> Void)?
    // Called once the small window is gone, however it went.
    var onStop: (() -> Void)?

    private(set) var isActive = false

    // Nil on a device that has no Picture in Picture.
    private let controller: AVPictureInPictureController?
    private var possibleObservation: NSKeyValueObservation?

    var isPossible: Bool {
        controller?.isPictureInPicturePossible ?? false
    }

    init(playerLayer: AVPlayerLayer) {
        controller = AVPictureInPictureController.isPictureInPictureSupported()
            ? AVPictureInPictureController(playerLayer: playerLayer)
            : nil
        super.init()
        controller?.delegate = self
        // Leaving the app while a title plays moves it to the small window.
        controller?.canStartPictureInPictureAutomaticallyFromInline = true
        possibleObservation = controller?.observe(\.isPictureInPicturePossible) { [weak self] _, _ in
            Task { @MainActor [weak self] in
                self?.onStateChange?()
            }
        }
    }

    func start() {
        guard let controller, controller.isPictureInPicturePossible, !isActive else { return }
        controller.startPictureInPicture()
    }

    func stop() {
        guard isActive else { return }
        controller?.stopPictureInPicture()
    }

    func pictureInPictureControllerDidStartPictureInPicture(_ controller: AVPictureInPictureController) {
        isActive = true
        onStart?()
        onStateChange?()
    }

    func pictureInPictureController(
        _ controller: AVPictureInPictureController,
        failedToStartPictureInPictureWithError error: Error
    ) {
        isActive = false
        onStateChange?()
    }

    func pictureInPictureController(
        _ controller: AVPictureInPictureController,
        restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void
    ) {
        guard let onRestore else {
            completionHandler(false)
            return
        }
        onRestore(completionHandler)
    }

    func pictureInPictureControllerDidStopPictureInPicture(_ controller: AVPictureInPictureController) {
        isActive = false
        onStop?()
        onStateChange?()
    }
}
#endif
