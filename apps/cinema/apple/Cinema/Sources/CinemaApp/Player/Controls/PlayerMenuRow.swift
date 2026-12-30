#if os(iOS)
import SwiftUI

// The row of menu buttons under the scrubber. It is empty until the Quality, Speed, Audio and
// Subtitles menus are added to it.
struct PlayerMenuRow: View {
    var body: some View {
        HStack(spacing: 20) {
            Spacer(minLength: 0)
        }
    }
}
#endif
