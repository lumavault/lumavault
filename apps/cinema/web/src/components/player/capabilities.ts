import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  QualityTier,
  type PlaybackCapabilitiesSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import Hls from 'hls.js'

import {
  AUDIO_CODEC_PROBES,
  CONTAINER_PROBES,
  DOLBY_VISION_PROBE,
  HDR_SCREEN_QUERY,
  VIDEO_CODEC_PROBES,
} from './constants'

export type PlaybackCapabilitiesInit = MessageInitShape<
  typeof PlaybackCapabilitiesSchema
>

function supported(
  probes: Record<string, string>,
  plays: (mimeType: string) => boolean,
): string[] {
  return Object.entries(probes)
    .filter(([, mimeType]) => plays(mimeType))
    .map(([name]) => name)
}

// Asks this browser what it can decode and show, so the server lists only videos that play.
export function detectPlaybackCapabilities(): PlaybackCapabilitiesInit {
  const video = document.createElement('video')
  const canPlay = (mimeType: string) => video.canPlayType(mimeType) !== ''
  // hls.js feeds MediaSource, whose answer for a codec can differ from the video element's. An
  // iPhone without it plays HLS natively.
  const mediaSource = Hls.getMediaSource()
  const decodes = mediaSource
    ? (mimeType: string) => mediaSource.isTypeSupported(mimeType)
    : canPlay
  const containers = supported(CONTAINER_PROBES, canPlay)
  if (!containers.includes('hls') && Hls.isSupported()) {
    containers.push('hls')
  }
  return {
    videoCodecs: supported(VIDEO_CODEC_PROBES, decodes),
    audioCodecs: supported(AUDIO_CODEC_PROBES, decodes),
    containers,
    maxHeight: 0,
    hdr: window.matchMedia(HDR_SCREEN_QUERY).matches,
    dolbyVision: decodes(DOLBY_VISION_PROBE),
    // Until the player has a quality menu (LUM-425), so an HDR original keeps playing in HDR
    // where it can. On Auto its standard-range copies would play instead.
    maxQuality: QualityTier.QUALITY_TIER_4K,
  }
}
