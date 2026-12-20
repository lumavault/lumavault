import type { MessageInitShape } from '@bufbuild/protobuf'
import type { PlaybackCapabilitiesSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import Hls from 'hls.js'

import { AUDIO_CODEC_PROBES, VIDEO_CODEC_PROBES } from './constants'
import { canPlayHlsNatively } from './use-hls'

export type PlaybackCapabilitiesInit = MessageInitShape<
  typeof PlaybackCapabilitiesSchema
>

function supported(
  video: HTMLVideoElement,
  probes: Record<string, string>,
): string[] {
  return Object.entries(probes)
    .filter(([, mimeType]) => video.canPlayType(mimeType) !== '')
    .map(([name]) => name)
}

// Asks this browser which codecs it can decode, and whether it plays HLS natively or through
// hls.js.
export function detectPlaybackCapabilities(): PlaybackCapabilitiesInit {
  const video = document.createElement('video')
  return {
    videoCodecs: supported(video, VIDEO_CODEC_PROBES),
    audioCodecs: supported(video, AUDIO_CODEC_PROBES),
    containers: canPlayHlsNatively() || Hls.isSupported() ? ['hls'] : [],
    maxHeight: 0,
  }
}
