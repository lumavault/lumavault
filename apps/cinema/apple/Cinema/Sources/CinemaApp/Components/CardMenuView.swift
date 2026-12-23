import CinemaCore
import SwiftUI

// The buttons of a card's menu, shared by the long press and a row's More button.
struct CardMenuButtons: View {
    let items: [CardMenuItem]
    let perform: (CardMenuAction) -> Void

    var body: some View {
        ForEach(items) { item in
            Button(role: item.isDestructive ? .destructive : nil) {
                perform(item.action)
            } label: {
                Label(item.title, systemImage: item.systemImage)
            }
        }
    }
}

extension View {
    // The long press menu every card in the full app shares.
    func cardMenu(_ subject: CardMenuSubject) -> some View {
        modifier(CardMenuModifier(subject: subject))
    }

    // For the Downloads tab, which also runs without the server and so runs its own actions.
    func cardMenu(items: [CardMenuItem], perform: @escaping (CardMenuAction) -> Void) -> some View {
        contextMenu {
            CardMenuButtons(items: items, perform: perform)
        }
    }
}

private struct CardMenuModifier: ViewModifier {
    let subject: CardMenuSubject
    @Environment(CardActionsModel.self) private var actions

    func body(content: Content) -> some View {
        content.cardMenu(items: actions.items(for: subject)) { action in
            Task { await actions.perform(action) }
        }
    }
}
