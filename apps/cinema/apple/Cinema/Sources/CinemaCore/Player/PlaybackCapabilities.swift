import CoreMedia
import Foundation
import LumaVaultSDK
import VideoToolbox

public enum ApplePlaybackCapabilities {
    // Probes the codecs and containers supported natively by AVPlayer on this Apple device.
    public static func current(
        hardwareAV1Supported: Bool = VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1)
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
        return capabilities
    }
}
