#if os(iOS)
import CinemaCore
import SwiftUI
import UIKit

// The row of buttons centered under the scrubber, in the web player's order.
struct PlayerMenuRow: View {
    let host: AVPlayerHostController

    var body: some View {
        HStack(spacing: 20) {
            if host.model.hasNextEpisode {
                nextEpisodeButton
            }
            SubtitlesMenu(host: host)
            AudioMenu(host: host)
            SpeedMenu(host: host)
            QualityMenu(host: host)
        }
    }

    private var nextEpisodeButton: some View {
        Button {
            Task { await host.model.playNextEpisode() }
        } label: {
            Image(systemName: "forward.end.fill")
                .font(.headline)
                .foregroundStyle(.white)
                .frame(width: PlayerControlsConstants.menuButtonSize, height: PlayerControlsConstants.menuButtonSize)
                .background(Color.black.opacity(0.55), in: Circle())
        }
        .accessibilityLabel("Next episode")
    }
}

// One row of a player menu.
struct PlayerMenuItem {
    let title: String
    let isChecked: Bool
    let action: () -> Void
}

// A round button that opens a system menu with one checked row. The controls stay up while
// the menu is open.
struct PlayerMenuButton: View {
    let controls: PlayerControlsModel
    // The menu's heading and the button's VoiceOver label.
    let title: String
    let icon: String
    // The checked row's title, read by VoiceOver as the button's value.
    let value: String
    let items: [PlayerMenuItem]

    var body: some View {
        MenuButtonRepresentable(controls: controls, title: title, icon: icon, value: value, items: items)
            .frame(width: PlayerControlsConstants.menuButtonSize, height: PlayerControlsConstants.menuButtonSize)
            .background(Color.black.opacity(0.55), in: Circle())
    }
}

// SwiftUI's own Menu does not say when it opens or closes, which the controls need to know.
private struct MenuButtonRepresentable: UIViewRepresentable {
    let controls: PlayerControlsModel
    let title: String
    let icon: String
    let value: String
    let items: [PlayerMenuItem]

    func makeUIView(context: Context) -> MenuButton {
        let button = MenuButton(type: .system)
        button.setImage(
            UIImage(systemName: icon, withConfiguration: UIImage.SymbolConfiguration(textStyle: .headline)),
            for: .normal
        )
        button.tintColor = .white
        button.showsMenuAsPrimaryAction = true
        // Rows keep their order top to bottom. The system would otherwise turn the list over
        // when the menu opens upwards.
        button.preferredMenuElementOrder = .fixed
        button.accessibilityLabel = title
        button.onOpenChange = { [controls] isOpen in
            controls.setMenuOpen(isOpen)
        }
        return button
    }

    func updateUIView(_ button: MenuButton, context: Context) {
        button.accessibilityValue = value
        button.menu = UIMenu(
            title: title,
            children: items.map { item in
                UIAction(title: item.title, state: item.isChecked ? .on : .off) { _ in
                    item.action()
                }
            }
        )
    }

    static func dismantleUIView(_ button: MenuButton, coordinator: ()) {
        // The button can go away with its menu still open, when the player closes under it.
        if button.isMenuOpen {
            button.onOpenChange?(false)
        }
    }
}

private final class MenuButton: UIButton {
    var onOpenChange: ((Bool) -> Void)?
    private(set) var isMenuOpen = false

    override func contextMenuInteraction(
        _ interaction: UIContextMenuInteraction,
        willDisplayMenuFor configuration: UIContextMenuConfiguration,
        animator: UIContextMenuInteractionAnimating?
    ) {
        super.contextMenuInteraction(interaction, willDisplayMenuFor: configuration, animator: animator)
        isMenuOpen = true
        onOpenChange?(true)
    }

    override func contextMenuInteraction(
        _ interaction: UIContextMenuInteraction,
        willEndFor configuration: UIContextMenuConfiguration,
        animator: UIContextMenuInteractionAnimating?
    ) {
        super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
        isMenuOpen = false
        onOpenChange?(false)
    }
}
#endif
