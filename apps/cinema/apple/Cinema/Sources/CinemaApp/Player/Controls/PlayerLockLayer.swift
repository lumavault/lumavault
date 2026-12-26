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

// Covers a locked player. It takes every touch, so nothing under it reacts, and a touch
// brings up the lock icon. Holding the icon unlocks. A short tap on it does not.
struct PlayerLockLayer: View {
    let controls: PlayerControlsModel

    @State private var isHolding = false

    private static let iconSize: CGFloat = 64

    var body: some View {
        ZStack {
            Color.clear
                .contentShape(Rectangle())
                .ignoresSafeArea()
                .onTapGesture {
                    controls.noteLockedTouch()
                }
                .accessibilityHidden(true)

            if controls.isLockIconShown {
                lockIcon
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: controls.isLockIconShown)
        // Hides the lock icon after the hide delay. The controls run the same wait, but they
        // are not on screen while the next episode loads.
        .task(id: controls.activityID) {
            let activityID = controls.activityID
            try? await Task.sleep(for: PlayerControlsConstants.hideDelay)
            guard !Task.isCancelled else { return }
            controls.quietDelayElapsed(for: activityID)
        }
    }

    private var lockIcon: some View {
        VStack(spacing: 10) {
            Image(systemName: "lock.fill")
                .font(.system(size: 26, weight: .semibold))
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
            Text("Hold to unlock")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
                .shadow(color: .black.opacity(0.8), radius: 6)
        }
        .contentShape(Rectangle())
        .onLongPressGesture(minimumDuration: PlayerControlsConstants.unlockHoldSeconds) {
            controls.unlock()
        } onPressingChanged: { isPressing in
            isHolding = isPressing
            // The icon stays up while it is held and for the hide delay after a short tap.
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
