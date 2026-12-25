#if os(iOS)
import CinemaCore
import SwiftUI

// Off, Auto and the title's subtitle languages. Hidden for a title with no subtitles to
// choose.
struct SubtitlesMenu: View {
    let host: AVPlayerHostController

    var body: some View {
        let menu = host.controls.subtitleMenu
        if !menu.rows.isEmpty {
            PlayerMenuButton(
                controls: host.controls,
                title: "Subtitles",
                icon: "captions.bubble",
                value: menu.checked.map(Self.title(of:)) ?? "",
                items: menu.rows.map { row in
                    PlayerMenuItem(title: Self.title(of: row), isChecked: row == menu.checked) {
                        host.selectSubtitles(row.selection)
                    }
                }
            )
        }
    }

    private static func title(of row: SubtitleMenuRow) -> String {
        switch row {
        case .off: "Off"
        case .automatic: "Auto"
        case .track(let track): track.name
        }
    }
}
#endif
