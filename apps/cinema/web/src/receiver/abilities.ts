import type { CastReceiverContext } from './cast'
import {
  PICTURE_SIZE_PROBES,
  VIDEO_CODEC_PROBES,
  VIDEO_PROBE_MIME_TYPE,
} from './constants'
import type { ReceiverAbilities } from './messages'

// Asks the TV what it decodes and shows, so the server lists only videos that play on it.
export function detectAbilities(
  context: CastReceiverContext,
): ReceiverAbilities {
  const decoded = Object.entries(VIDEO_CODEC_PROBES).filter(([, codec]) =>
    context.canDisplayType(VIDEO_PROBE_MIME_TYPE, codec),
  )
  // The largest size any decoded codec plays. A TV that plays 4K only in HEVC still gets 4K.
  const largest = PICTURE_SIZE_PROBES.find(({ width, height }) =>
    decoded.some(([, codec]) =>
      context.canDisplayType(VIDEO_PROBE_MIME_TYPE, codec, width, height),
    ),
  )
  // Null until the Cast system is ready. A sender can only ask after that.
  const device = context.getDeviceCapabilities()
  return {
    videoCodecs: decoded.map(([name]) => name),
    hdr: device?.is_hdr_supported === true,
    dolbyVision: device?.is_dv_supported === true,
    maxWidth: largest?.width ?? 0,
    maxHeight: largest?.height ?? 0,
  }
}
