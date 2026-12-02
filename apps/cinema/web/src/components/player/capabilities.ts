import type { MessageInitShape } from '@bufbuild/protobuf'
import type { PlaybackCapabilitiesSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import Hls from 'hls.js'

import {
  AUDIO_CODEC_PROBES,
  CONTAINER_PROBES,
  VIDEO_CODEC_PROBES,
} from './constants'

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

// Asks this browser which codecs and containers it can decode, so the server can pick a source.
export function detectPlaybackCapabilities(): PlaybackCapabilitiesInit {
  const video = document.createElement('video')
  const containers = supported(video, CONTAINER_PROBES)
  if (!containers.includes('hls') && Hls.isSupported()) {
    containers.push('hls')
  }
  return {
    videoCodecs: supported(video, VIDEO_CODEC_PROBES),
    audioCodecs: supported(video, AUDIO_CODEC_PROBES),
    containers,
    maxHeight: 0,
  }
}
