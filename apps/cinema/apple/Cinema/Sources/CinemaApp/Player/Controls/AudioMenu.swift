#if os(iOS)
import CinemaCore
import SwiftUI

// The title's audio tracks. Hidden when there is nothing to choose: a title with fewer than
// two.
struct AudioMenu: View {
    let host: AVPlayerHostController

    var body: some View {
        let names = host.controls.audioTrackNames
        if names.count >= 2 {
            let checked = host.controls.checkedAudioTrack
            PlayerMenuButton(
                controls: host.controls,
                title: "Audio",
                icon: "waveform",
                value: checked.map { names[$0] } ?? "",
                items: names.enumerated().map { index, name in
                    PlayerMenuItem(title: name, isChecked: index == checked) {
                        host.selectAudioTrack(index)
                    }
                }
            )
        }
    }
}
#endif
