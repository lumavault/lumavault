import type { CopyKindValue } from '#/data/cinema/media-file/types.js'

import type { QualityTier } from './copy-plan.js'

// Quality tiers, highest first.
export const TIERS: readonly QualityTier[] = ['4k', '1080p', '720p', '480p']

// Dolby Vision profile 5 has no HDR10 base layer, so copies would come out in the wrong colours.
export const DOLBY_VISION_NO_COPIES = 5

// Where each tier above 480p starts, shared with Cinema Sources' presets and the downloader's
// stored quality. A video reaches a tier by width or height, whichever gets there first, since
// widescreen films are shorter than their tier (1080p is often 1920x800).
export const TIER_MIN_SIZE: readonly {
  tier: QualityTier
  width: number
  height: number
}[] = [
  { tier: '4k', width: 3200, height: 1800 },
  { tier: '1080p', width: 1600, height: 900 },
  { tier: '720p', width: 1100, height: 650 },
]

// Covers every HEVC copy kind. Off until the downloader can make them (LUM-541). Turning it on is
// a copy rule change, so it ships with a migration that clears failed_copy_kinds.
export const HEVC_COPIES_ENABLED = false

// A 4K HEVC original whose video runs above this many bits per second also gets the 4K HEVC copy.
export const HEVC_4K_COPY_MIN_SOURCE_BITRATE = 40_000_000

// Every copy's encoder may hold its peak rate over this many seconds of buffer.
export const COPY_BUFFER_SECONDS = 2

// The box each copy is fitted into and its rates in bits per second, in the order copies are
// made. Peaks are 1.5 times the average, as LUM-535 measured them. The 1080p and 720p HEVC rates
// are estimates until LUM-541 measures them.
export const COPY_KIND_SPECS: readonly {
  kind: CopyKindValue
  tier: QualityTier
  codec: 'h264' | 'hevc'
  boxWidth: number
  boxHeight: number
  averageBitrate: number
  maxBitrate: number
}[] = [
  {
    kind: 'h264_1080p',
    tier: '1080p',
    codec: 'h264',
    boxWidth: 1920,
    boxHeight: 1080,
    averageBitrate: 6_000_000,
    maxBitrate: 9_000_000,
  },
  {
    kind: 'h264_720p',
    tier: '720p',
    codec: 'h264',
    boxWidth: 1280,
    boxHeight: 720,
    averageBitrate: 3_000_000,
    maxBitrate: 4_500_000,
  },
  {
    kind: 'h264_480p',
    tier: '480p',
    codec: 'h264',
    boxWidth: 854,
    boxHeight: 480,
    averageBitrate: 1_500_000,
    maxBitrate: 2_250_000,
  },
  {
    kind: 'hevc_1080p',
    tier: '1080p',
    codec: 'hevc',
    boxWidth: 1920,
    boxHeight: 1080,
    averageBitrate: 7_000_000,
    maxBitrate: 10_500_000,
  },
  {
    kind: 'hevc_720p',
    tier: '720p',
    codec: 'hevc',
    boxWidth: 1280,
    boxHeight: 720,
    averageBitrate: 3_500_000,
    maxBitrate: 5_250_000,
  },
  {
    kind: 'hevc_4k',
    tier: '4k',
    codec: 'hevc',
    boxWidth: 3840,
    boxHeight: 2160,
    averageBitrate: 20_000_000,
    maxBitrate: 30_000_000,
  },
]
