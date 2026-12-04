import type { AddonResolution } from '#/lib/addons/index.js'

// How long one fan-out waits for each source before counting it as a miss.
export const SOURCE_CHECK_TIMEOUT_MS = 5_000

export const DAY_MS = 24 * 60 * 60 * 1000

// Vertical pixel count for each resolution label an add-on reports.
export const RESOLUTION_HEIGHTS: Record<AddonResolution, number> = {
  '4320p': 4320,
  '2160p': 2160,
  '1440p': 1440,
  '1080p': 1080,
  '720p': 720,
  '576p': 576,
  '540p': 540,
  '480p': 480,
  '400p': 400,
  '360p': 360,
}
