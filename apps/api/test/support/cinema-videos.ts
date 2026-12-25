import type { ObjectLayout } from '#/data/cinema/object-layout/types.js'
import type { PlayerProfile } from '#/routers/cinema/hls-ladder.js'

/** An Apple TV on an HDR screen. */
export const APPLE_TV: PlayerProfile = {
  videoCodecs: ['h264', 'hevc'],
  hdr: true,
  dolbyVision: true,
  surround: true,
}

/** Chrome with HEVC decoding on a standard-range screen. */
export const CHROME_SDR: PlayerProfile = {
  videoCodecs: ['h264', 'hevc', 'av1', 'vp9'],
  hdr: false,
  dolbyVision: false,
  surround: false,
}

type VideoShape = Pick<ObjectLayout, 'codec' | 'width' | 'height'> &
  Partial<ObjectLayout>

/** Stored videos by name: originals of each kind and the copies the downloader makes. */
export const VIDEOS = {
  hevc_4k_hdr_remux: {
    codec: 'hvc1.2.4.L153.B0',
    width: 3840,
    height: 2160,
    videoRange: 'pq',
    sizeBytes: 70_000_000,
  },
  hevc_4k_hdr: {
    codec: 'hvc1.2.4.L153.B0',
    width: 3840,
    height: 2160,
    videoRange: 'pq',
    sizeBytes: 20_000_000,
  },
  av1_4k_hdr: {
    codec: 'av01.0.13M.10',
    width: 3840,
    height: 2160,
    videoRange: 'pq',
  },
  dolby_vision_5: {
    codec: 'dvh1.05.06',
    width: 3840,
    height: 2160,
    videoRange: 'pq',
  },
  hevc_1080p_hdr: {
    codec: 'hvc1.2.4.L120.B0',
    width: 1920,
    height: 1080,
    videoRange: 'pq',
  },
  hevc_720p_hdr: {
    codec: 'hvc1.2.4.L93.B0',
    width: 1280,
    height: 720,
    videoRange: 'pq',
  },
  hevc_1080p: { codec: 'hvc1.1.6.L120.90', width: 1920, height: 1080 },
  h264_4k: { codec: 'avc1.640033', width: 3840, height: 2160 },
  h264_1080p: { codec: 'avc1.640028', width: 1920, height: 1080 },
  h264_720p: { codec: 'avc1.64001F', width: 1280, height: 720 },
  h264_480p: { codec: 'avc1.64001E', width: 854, height: 480 },
} satisfies Record<string, VideoShape>

/** A saved layout of a two-second video at 24 frames per second. */
export function videoLayout(shape: VideoShape): ObjectLayout {
  const sizeBytes = shape.sizeBytes ?? 1_000_000
  return {
    initLength: 1000,
    videoRange: 'sdr',
    frameRate: 24,
    atmos: false,
    fragments: [
      {
        offset: 1000,
        length: sizeBytes - 1000,
        durationSeconds: 2,
        iframeLength: 500,
      },
    ],
    ...shape,
    sizeBytes,
  }
}
