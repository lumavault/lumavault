import type { RequestModeValue } from '#/data/cinema/download-job/types.js'
import { WHEN_READY_PRESET, type QualityPreset } from '#/lib/addons/index.js'

// How often the candidate worker puts back expired leases and ranks queued jobs.
export const CANDIDATE_INTERVAL_MS = 30_000

// Queued jobs ranked per pass. Each asks every enabled source, so passes stay short.
export const CANDIDATE_BATCH_SIZE = 20

// Reasons a job ends Unavailable, shown in the Portal's Downloads card.
export const NO_LOOKUP_REASON =
  'Sources cannot look up this title because it has no IMDb ID.'
export const NO_ACCEPTABLE_CANDIDATE_REASON =
  'No source offered an acceptable copy.'

// The preset Wait for quality jobs rank by until the Super-Admin setting from D.8 replaces it.
export const WAIT_FOR_QUALITY_PRESET = '1080p' satisfies QualityPreset

// The preset each mode ranks by. Play now always ranks by the watchable floor.
export const MODE_PRESETS: Record<RequestModeValue, QualityPreset> = {
  when_ready: WHEN_READY_PRESET,
  wait_for_quality: WAIT_FOR_QUALITY_PRESET,
  asap: 'play_now',
}
