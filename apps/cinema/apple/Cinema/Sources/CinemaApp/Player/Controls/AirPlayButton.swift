#if os(iOS)
import AVKit
import CinemaCore
import SwiftUI

// The system's route picker button, which sends the video to an Apple TV or another AirPlay
// screen. The system draws its icon and the list of screens, and gives the button its
// VoiceOver label, AirPlay.
struct AirPlayButton: View {
    let controls: PlayerControlsModel

    var body: some View {
        RoutePicker(controls: controls)
            .frame(width: 40, height: 40)
            .background(Color.black.opacity(0.55), in: Circle())
    }
}

private struct RoutePicker: UIViewRepresentable {
    let controls: PlayerControlsModel

    func makeCoordinator() -> Coordinator {
        Coordinator(controls: controls)
    }

    func makeUIView(context: Context) -> AVRoutePickerView {
        let picker = AVRoutePickerView()
        picker.tintColor = .white
        picker.prioritizesVideoDevices = true
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIView(_ picker: AVRoutePickerView, context: Context) {}

    static func dismantleUIView(_ picker: AVRoutePickerView, coordinator: Coordinator) {
        // The button can go away with the list still open, when the player closes under it.
        coordinator.controls.setMenuOpen(false)
    }

    // Keeps the controls up while the list of screens is open, as for a menu.
    @MainActor
    final class Coordinator: NSObject, @preconcurrency AVRoutePickerViewDelegate {
        let controls: PlayerControlsModel

        init(controls: PlayerControlsModel) {
            self.controls = controls
        }

        func routePickerViewWillBeginPresentingRoutes(_ routePickerView: AVRoutePickerView) {
            controls.setMenuOpen(true)
        }

        func routePickerViewDidEndPresentingRoutes(_ routePickerView: AVRoutePickerView) {
            controls.setMenuOpen(false)
        }
    }
}
#endif
