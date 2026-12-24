import type { AddonResolution, QualityPreset } from '#/lib/addons/index.js'

// How long one fan-out waits for each source before counting it as a miss.
export const SOURCE_CHECK_TIMEOUT_MS = 5_000

export const DAY_MS = 24 * 60 * 60 * 1000

// A fresh episode whose stored copies all failed is ranked again this long after.
export const FRESH_RELEASE_REQUEUE_MS = 30 * 60 * 1000

// Why a job ended unavailable when no release had its audio language, given the language's name.
export const missingAudioReason = (language: string) =>
  `No release has ${language} audio`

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

// A job's live stats expire this long after its last report that carried stats or conversion
// progress.
export const LIVE_JOB_EXPIRY_MS = 5_000

// The downloader reports at least every 15 seconds even when every slot is busy converting.
export const DOWNLOADER_STATUS_FRESH_MS = 30_000

// Speed history keeps one average per bucket for the last 10 minutes.
export const SPEED_HISTORY_BUCKET_MS = 5_000
export const SPEED_HISTORY_POINTS = 120

// Live stat streams push changes this often, resend unchanged state as a heartbeat, and close
// after a while so the client reconnects and its access is checked again.
export const LIVE_STREAM_PUSH_MS = 1_000
export const LIVE_STREAM_HEARTBEAT_MS = 15_000
export const LIVE_STREAM_MAX_OPEN_MS = 5 * 60 * 1000

// Re-downloads never come from a viewer, so they wait behind everything else at the lowest
// priority.
export const REDOWNLOAD_JOB_PRIORITY = 'low'

// The lowest preset a copy fetched for a missing audio language may have, whatever the stored
// copy's is.
export const MISSING_AUDIO_MIN_PRESET = '1080p'

const PRESET_NAMES: Record<QualityPreset, string> = {
  '4k_remux': '4K Remux',
  '4k': '4K',
  '1080p': '1080p',
  '720p': '720p',
  play_now: 'Play now',
}

// Why a re-download ended Unavailable at once, shown in the Portal's Downloads card.
export const noReleaseAtTargetReason = (preset: QualityPreset) =>
  `No release reaches the stored copy's ${PRESET_NAMES[preset]} quality.`
export const noLookupRedownloadReason =
  'Sources cannot look up this title because it has no IMDb ID.'

// The downloader's current conversion rule, mirrored from ConversionRuleVersion in
// services/downloader/internal/constants. Files made by an older rule, or before rules were
// reported, are downloaded again. Bump both together when the rule changes.
export const CONVERSION_RULE_VERSION = 1
