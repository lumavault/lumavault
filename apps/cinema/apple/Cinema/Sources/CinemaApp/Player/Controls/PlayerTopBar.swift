#if os(iOS)
import CinemaCore
import SwiftUI

// The top row of the player controls: Close, what is playing, AirPlay, Picture in Picture and Lock.
struct PlayerTopBar: View {
    let host: AVPlayerHostController
    let title: String
    let subtitle: String?
    let onClose: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            PlayerCloseButton(action: onClose)

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(.white)
                    .lineLimit(1)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.75))
                        .lineLimit(1)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)

            Spacer(minLength: 12)

            AirPlayButton(controls: host.controls)

            if host.controls.isPictureInPicturePossible {
                Button {
                    host.controls.noteActivity()
                    host.startPictureInPicture()
                } label: {
                    Image(systemName: "pip.enter")
                        .font(.headline.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(width: 40, height: 40)
                        .background(Color.black.opacity(0.55), in: Circle())
                }
                .accessibilityLabel("Picture in Picture")
            }

            PlayerLockButton(controls: host.controls)
        }
    }
}
#endif
