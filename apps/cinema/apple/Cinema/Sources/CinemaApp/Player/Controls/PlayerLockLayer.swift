#if os(iOS)
import CinemaCore
import SwiftUI

// The lock button in the top bar. Locking hides the controls and makes touches do nothing.
struct PlayerLockButton: View {
    let controls: PlayerControlsModel

    var body: some View {
        Button {
            controls.lock()
        } label: {
            Image(systemName: "lock.open.fill")
                .font(.headline.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 40, height: 40)
                .background(Color.black.opacity(0.55), in: Circle())
        }
        .accessibilityLabel("Lock screen")
        .accessibilityHint("Hides the controls and ignores touches until you unlock")
    }
}

// Covers a locked player. It takes every touch, so nothing under it reacts. The lock icon
// shows briefly after locking; after that a tap shows or hides it. Holding the icon unlocks.
// A short tap on it does not.
struct PlayerLockLayer: View {
    let controls: PlayerControlsModel

    @State private var isHolding = false

    private static let iconSize: CGFloat = 44

    var body: some View {
        ZStack {
            Color.clear
                .contentShape(Rectangle())
                .ignoresSafeArea()
                .onTapGesture {
                    controls.toggleLockIcon()
                }
                .accessibilityHidden(true)

            if controls.isLockIconShown {
                lockIcon
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: controls.isLockIconShown)
        .task {
            try? await Task.sleep(for: PlayerControlsConstants.lockIconFirstShowing)
            guard !Task.isCancelled else { return }
            controls.lockIconFirstShowingElapsed()
        }
    }

    private var lockIcon: some View {
        Image(systemName: "lock.fill")
            .font(.system(size: 18, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: Self.iconSize, height: Self.iconSize)
            .background(Color.black.opacity(0.55), in: Circle())
            // A ring fills around the icon over the time it must be held.
            .overlay {
                Circle()
                    .trim(from: 0, to: isHolding ? 1 : 0)
                    .stroke(.white, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .animation(
                        isHolding
                            ? .linear(duration: PlayerControlsConstants.unlockHoldSeconds)
                            : .easeOut(duration: 0.15),
                        value: isHolding
                    )
            }
            // Under the icon, which stays where it was.
            .overlay(alignment: .bottom) {
                Text("Hold to unlock")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
                    .shadow(color: .black.opacity(0.6), radius: 6)
                    .fixedSize()
                    .alignmentGuide(.bottom) { $0[.top] - 8 }
            }
            // A little room around the icon for the finger.
            .padding(12)
            .contentShape(Rectangle())
            .onLongPressGesture(minimumDuration: PlayerControlsConstants.unlockHoldSeconds) {
                controls.unlock()
            } onPressingChanged: { isPressing in
                isHolding = isPressing
                // A finger on the icon keeps it up, so a hold begun in its first showing can finish.
                controls.noteLockedTouch()
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Unlock screen")
            .accessibilityAddTraits(.isButton)
            // VoiceOver and Switch Control cannot hold, and their activation is deliberate.
            .accessibilityAction {
                controls.unlock()
            }
    }
}
#endif
