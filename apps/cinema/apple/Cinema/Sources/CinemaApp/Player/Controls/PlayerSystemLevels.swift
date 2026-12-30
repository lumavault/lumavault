#if os(iOS)
import AVFoundation
import CinemaCore
import MediaPlayer
import SwiftUI
import UIKit

// What the brightness swipe changed, so the player can put the screen back as it found it.
@MainActor
final class ScreenBrightnessSession {
    private weak var screen: UIScreen?
    private var originalBrightness: CGFloat?

    func set(_ brightness: CGFloat, on screen: UIScreen) {
        if originalBrightness == nil {
            originalBrightness = screen.brightness
            self.screen = screen
        }
        screen.brightness = brightness
    }

    func restore() {
        if let originalBrightness {
            screen?.brightness = originalBrightness
        }
        originalBrightness = nil
    }
}

// Reads and sets the screen brightness and the system volume for the level swipes. It works
// through the hidden view that SystemLevelsAnchor puts in the player, and does nothing until
// that view is in a window.
@MainActor
final class PlayerSystemLevels {
    fileprivate weak var volumeView: MPVolumeView?

    private var screen: UIScreen? {
        volumeView?.window?.windowScene?.screen
    }

    // The system volume slider. An app has no other supported way to set the system volume.
    private var volumeSlider: UISlider? {
        volumeView?.subviews.lazy.compactMap { $0 as? UISlider }.first
    }

    func level(of kind: PlayerLevelKind) -> Double {
        switch kind {
        case .brightness:
            Double(screen?.brightness ?? 0)
        case .volume:
            Double(AVAudioSession.sharedInstance().outputVolume)
        }
    }

    func set(_ bar: PlayerLevelBar, brightness: ScreenBrightnessSession) {
        switch bar.kind {
        case .brightness:
            if let screen {
                brightness.set(CGFloat(bar.level), on: screen)
            }
        case .volume:
            volumeSlider?.value = Float(bar.level)
        }
    }
}

// Keeps the system volume view in the player without showing it. While it is there the system
// shows no volume overlay of its own, and the player's volume bar stands in for it. Reports
// every change of the system volume, which is how a press of a hardware button is seen.
struct SystemLevelsAnchor: UIViewRepresentable {
    let levels: PlayerSystemLevels
    let onVolumeChange: @MainActor (Double) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onVolumeChange: onVolumeChange)
    }

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        container.clipsToBounds = true
        container.isUserInteractionEnabled = false
        let volumeView = MPVolumeView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        // A fully clear or hidden view would let the system overlay back in.
        volumeView.alpha = 0.01
        container.addSubview(volumeView)
        levels.volumeView = volumeView
        return container
    }

    func updateUIView(_ view: UIView, context: Context) {}

    @MainActor
    final class Coordinator {
        private var observation: NSKeyValueObservation?

        init(onVolumeChange: @escaping @MainActor (Double) -> Void) {
            observation = AVAudioSession.sharedInstance().observe(\.outputVolume, options: [.new]) { _, change in
                guard let volume = change.newValue else { return }
                Task { @MainActor in
                    onVolumeChange(Double(volume))
                }
            }
        }
    }
}
#endif
