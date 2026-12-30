#if os(iOS)
import CinemaCore
import SwiftUI

// The playback speeds, the same list as the web player.
struct SpeedMenu: View {
    let host: AVPlayerHostController

    var body: some View {
        PlayerMenuButton(
            controls: host.controls,
            title: "Playback speed",
            icon: "gauge.with.needle",
            value: Self.label(for: host.controls.speed),
            items: PlayerControlsConstants.speeds.map { speed in
                PlayerMenuItem(title: Self.label(for: speed), isChecked: speed == host.controls.speed) {
                    host.setSpeed(speed)
                }
            }
        )
    }

    private static func label(for speed: Float) -> String {
        speed == PlayerControlsConstants.normalSpeed ? "Normal" : "\(speed.formatted())x"
    }
}
#endif
