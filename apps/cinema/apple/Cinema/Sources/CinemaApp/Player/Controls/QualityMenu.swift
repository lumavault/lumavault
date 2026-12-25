#if os(iOS)
import CinemaCore
import SwiftUI

// Auto and the title's own qualities, highest first, with the same rows and checked row as
// the Apple TV menu. Hidden when there is nothing to choose: a title with fewer than two
// qualities, which includes every download.
struct QualityMenu: View {
    let host: AVPlayerHostController

    var body: some View {
        let qualities = host.model.currentStream?.qualities ?? []
        if qualities.count >= 2 {
            let setting = host.model.qualityCap
            let checked = setting.cap.effective(among: qualities)
            let autoLabel = QualityCap.autoLabel(choice: setting.cap, pictureSize: host.controls.pictureSize)
            PlayerMenuButton(
                controls: host.controls,
                title: "Quality",
                icon: "gearshape",
                value: checked == .auto ? autoLabel : checked.label,
                items: ([.auto] + qualities).map { cap in
                    PlayerMenuItem(title: cap == .auto ? autoLabel : cap.label, isChecked: cap == checked) {
                        // The checked row may stand for a higher saved choice, which picking it keeps.
                        guard cap != checked else { return }
                        setting.cap = cap
                        Task { await host.model.reloadForQualityCap() }
                    }
                }
            )
        }
    }
}
#endif
