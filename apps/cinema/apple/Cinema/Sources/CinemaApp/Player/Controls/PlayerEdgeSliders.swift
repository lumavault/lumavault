#if os(iOS)
import AVFoundation
import CinemaCore
import MediaPlayer
import SwiftUI
import UIKit

// The brightness button at the left edge of the player and the volume button at the right,
// each growing into its slider.
struct PlayerEdgeSliderRow: View {
    let controls: PlayerControlsModel
    let brightness: ScreenBrightnessSession
    // How tall an open slider is, and how far it moves up from mid-height to fit.
    let openLength: CGFloat
    let openOffset: CGFloat
    let showsVolume: Bool

    var body: some View {
        HStack {
            control(.brightness, icon: "sun.max.fill", label: "Brightness") {
                BrightnessSlider(controls: controls, session: brightness)
            }
            Spacer(minLength: 0)
            if showsVolume {
                control(.volume, icon: "speaker.wave.2.fill", label: "Volume") {
                    SystemVolumeSlider(controls: controls)
                }
            }
        }
        .animation(.spring(duration: 0.3), value: controls.openSlider)
    }

    private func control(
        _ slider: PlayerEdgeSlider,
        icon: String,
        label: String,
        @ViewBuilder sliderView: @escaping () -> some View
    ) -> some View {
        PlayerEdgeSliderControl(
            controls: controls,
            slider: slider,
            icon: icon,
            label: label,
            openLength: openLength,
            sliderView: sliderView
        )
        .offset(y: controls.openSlider == slider ? openOffset : 0)
    }
}

// A round button at a side edge of the player that grows in place into a vertical slider, with
// its icon staying at the bottom, and shrinks back to the button.
private struct PlayerEdgeSliderControl<SliderView: View>: View {
    let controls: PlayerControlsModel
    let slider: PlayerEdgeSlider
    let icon: String
    let label: String
    // How tall the control is when open.
    let openLength: CGFloat
    // The horizontal slider, which is turned to run from bottom to top.
    @ViewBuilder let sliderView: () -> SliderView

    private static var buttonSize: CGFloat {
        PlayerControlsConstants.menuButtonSize
    }

    private var isOpen: Bool {
        controls.openSlider == slider
    }

    private var sliderLength: CGFloat {
        openLength - Self.buttonSize - 12
    }

    var body: some View {
        VStack(spacing: 0) {
            if isOpen {
                sliderView()
                    .frame(width: sliderLength, height: Self.buttonSize)
                    .rotationEffect(.degrees(-90))
                    .frame(width: Self.buttonSize, height: sliderLength)
                    .padding(.top, 12)
                    .transition(.opacity)
            }
            Button {
                controls.toggleSlider(slider)
            } label: {
                Image(systemName: icon)
                    .font(.headline)
                    .foregroundStyle(.white)
                    .frame(width: Self.buttonSize, height: Self.buttonSize)
                    .contentShape(Circle())
            }
            .accessibilityLabel(label)
            .accessibilityValue(isOpen ? "Slider open" : "Slider closed")
        }
        .frame(width: Self.buttonSize, height: isOpen ? openLength : Self.buttonSize, alignment: .bottom)
        .background(Color.black.opacity(0.55), in: Capsule())
        .clipShape(Capsule())
    }
}

// What the brightness slider changed, so the player can put the screen back as it found it.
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

// A slider that shows and sets the brightness of the screen its window is on.
struct BrightnessSlider: UIViewRepresentable {
    let controls: PlayerControlsModel
    let session: ScreenBrightnessSession

    func makeCoordinator() -> Coordinator {
        Coordinator(controls: controls, session: session)
    }

    func makeUIView(context: Context) -> ScreenSlider {
        let slider = ScreenSlider()
        slider.minimumTrackTintColor = .white
        slider.accessibilityLabel = "Brightness"
        slider.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .valueChanged)
        slider.addTarget(context.coordinator, action: #selector(Coordinator.touched), for: .touchDown)
        slider.addTarget(
            context.coordinator,
            action: #selector(Coordinator.released),
            for: [.touchUpInside, .touchUpOutside, .touchCancel]
        )
        return slider
    }

    func updateUIView(_ slider: ScreenSlider, context: Context) {}

    static func dismantleUIView(_ slider: ScreenSlider, coordinator: Coordinator) {
        coordinator.released()
    }

    @MainActor
    final class Coordinator: NSObject {
        let controls: PlayerControlsModel
        let session: ScreenBrightnessSession

        init(controls: PlayerControlsModel, session: ScreenBrightnessSession) {
            self.controls = controls
            self.session = session
        }

        // The controls stay up while a finger rests on the slider.
        @objc func touched() {
            controls.setSliderTouched(true)
        }

        @objc func released() {
            controls.setSliderTouched(false)
        }

        @objc func changed(_ slider: UISlider) {
            controls.noteActivity()
            guard let screen = slider.window?.windowScene?.screen else { return }
            session.set(CGFloat(slider.value), on: screen)
        }
    }
}

// Takes its value from the screen once it is in a window, which is when the screen is known.
final class ScreenSlider: UISlider {
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if let screen = window?.windowScene?.screen {
            value = Float(screen.brightness)
        }
    }
}

// The system lays its volume slider out toward one edge of the view. Turned upright in a
// narrow capsule that pushes it off centre and under the capsule's edge, so it is centred here.
private final class CenteredVolumeView: MPVolumeView {
    override func volumeSliderRect(forBounds bounds: CGRect) -> CGRect {
        var rect = super.volumeSliderRect(forBounds: bounds)
        rect.origin.y = bounds.midY - rect.height / 2
        return rect
    }
}

// The system volume slider. The system owns it: it sets the device volume, follows the
// hardware buttons and has its own VoiceOver label. An app has no other supported way to set
// the system volume.
struct SystemVolumeSlider: UIViewRepresentable {
    let controls: PlayerControlsModel

    func makeCoordinator() -> Coordinator {
        Coordinator(controls: controls)
    }

    func makeUIView(context: Context) -> MPVolumeView {
        let view = CenteredVolumeView()
        view.tintColor = .white
        // The top bar has the AirPlay button. Without this the view adds its own beside the
        // slider when a wireless output is in reach.
        view.showsRouteButton = false
        return view
    }

    func updateUIView(_ view: MPVolumeView, context: Context) {}

    // Keeps the controls up while the volume changes, from the slider or the hardware buttons.
    @MainActor
    final class Coordinator {
        private var observation: NSKeyValueObservation?

        init(controls: PlayerControlsModel) {
            observation = AVAudioSession.sharedInstance().observe(\.outputVolume) { _, _ in
                Task { @MainActor in
                    controls.noteActivity()
                }
            }
        }
    }
}
#endif
