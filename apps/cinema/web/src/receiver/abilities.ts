import type { CastReceiverContext } from './cast'
import {
  DOLBY_VISION_PROBE,
  PICTURE_SIZE_PROBES,
  VIDEO_CODEC_NAMES,
  VIDEO_PROBE_MIME_TYPE,
  type PictureSizeProbe,
  type VideoCodecName,
} from './constants'
import type { ReceiverAbilities } from './messages'

// Asks the TV what it decodes and shows, so the server lists only videos that play on it.
export function detectAbilities(
  context: CastReceiverContext,
): ReceiverAbilities {
  const plays = (size: PictureSizeProbe, codec: VideoCodecName) =>
    context.canDisplayType(
      VIDEO_PROBE_MIME_TYPE,
      size.codecs[codec],
      size.width,
      size.height,
    )
  const videoCodecs = VIDEO_CODEC_NAMES.filter((codec) =>
    PICTURE_SIZE_PROBES.some((size) => plays(size, codec)),
  )
  // The largest size any codec plays. A TV that plays 4K only in HEVC still gets 4K.
  const largest = PICTURE_SIZE_PROBES.find((size) =>
    videoCodecs.some((codec) => plays(size, codec)),
  )
  // Null until the Cast system is ready. A sender can only ask after that.
  const device = context.getDeviceCapabilities()
  return {
    videoCodecs,
    hdr: device?.is_hdr_supported === true,
    // The device flag alone covers any Dolby Vision profile, so the decoder is asked as well.
    dolbyVision:
      device?.is_dv_supported === true &&
      context.canDisplayType(VIDEO_PROBE_MIME_TYPE, DOLBY_VISION_PROBE),
    maxWidth: largest?.width ?? 0,
    maxHeight: largest?.height ?? 0,
  }
}
