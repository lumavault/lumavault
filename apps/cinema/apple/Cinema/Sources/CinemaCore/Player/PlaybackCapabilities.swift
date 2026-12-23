import AVFoundation
import CoreMedia
import Foundation
import LumaVaultSDK
import VideoToolbox

public enum ApplePlaybackCapabilities {
    // Probes the codecs, containers and dynamic range AVPlayer supports on this Apple device.
    public static func current(
        hardwareAV1Supported: Bool = VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1),
        hdrScreen: Bool = AVPlayer.eligibleForHDRPlayback
    ) -> Lumavault_Cinema_V1_PlaybackCapabilities {
        var capabilities = Lumavault_Cinema_V1_PlaybackCapabilities()
        var videoCodecs = ["h264", "hevc"]
        if hardwareAV1Supported {
            videoCodecs.append("av1")
        }
        capabilities.videoCodecs = videoCodecs
        capabilities.audioCodecs = ["aac", "ac3", "eac3", "flac"]
        capabilities.containers = ["mp4", "mov", "hls"]
        capabilities.maxHeight = 0
        capabilities.hdr = hdrScreen
        // Every supported device decodes Dolby Vision and converts it for a standard-range screen.
        capabilities.dolbyVision = true
        // Until the app has a quality setting (LUM-544), so an HDR original keeps playing in HDR.
        // On Auto its standard-range copies would play instead.
        capabilities.maxQuality = .qualityTier4K
        return capabilities
    }
}
