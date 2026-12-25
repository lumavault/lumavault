#if os(iOS)
import AVFoundation
import SwiftUI
import UIKit

// Draws the player's picture, and the captions the system renders with it, on a player layer.
final class PlayerLayerView: UIView {
    override static var layerClass: AnyClass {
        AVPlayerLayer.self
    }

    var playerLayer: AVPlayerLayer {
        // The layer class above makes this cast always succeed.
        layer as! AVPlayerLayer
    }
}

// Shows the host's own view, so the picture carries on when the player screen is rebuilt.
struct PlayerLayerRepresentable: UIViewRepresentable {
    let host: AVPlayerHostController

    func makeUIView(context: Context) -> PlayerLayerView {
        host.playerView
    }

    func updateUIView(_ uiView: PlayerLayerView, context: Context) {}
}
#endif
