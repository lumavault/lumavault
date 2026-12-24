import type { LadderPreset } from '#/lib/addons/index.js'

// How often the candidate worker puts back expired leases and ranks queued jobs.
export const CANDIDATE_INTERVAL_MS = 30_000

// Queued jobs ranked per pass. Each asks every enabled source, so passes stay short.
export const CANDIDATE_BATCH_SIZE = 20

// Reasons a job ends Unavailable, shown in the Portal's Downloads card.
export const NO_LOOKUP_REASON =
  'Sources cannot look up this title because it has no IMDb ID.'
export const NO_ACCEPTABLE_CANDIDATE_REASON =
  'No source offered an acceptable copy.'
export const EPISODE_GONE_REASON = 'TMDB no longer lists this episode.'

// How long a job waits before checking TMDB again when its episode lost its air date.
export const NO_AIR_DATE_RECHECK_MS = 24 * 60 * 60 * 1000

// A fresh episode's retries stop doubling at this wait until the day after its air date ends,
// in UTC. Six failures in a row reach it, so doubling picks up from there once that day is over.
export const FRESH_STEADY_RETRY_MS = 30 * 60 * 1000
export const FRESH_STEADY_FAILURES = 6
export const FRESH_STEADY_DAYS_AFTER_AIR_DATE = 2

// For this long from the first offer, a fresh episode stores only copies at this preset or
// better, since the first copies out are often low bitrate.
export const FRESH_HOLD_MS = 12 * 60 * 60 * 1000
export const FRESH_HOLD_PRESET = '1080p' satisfies LadderPreset
