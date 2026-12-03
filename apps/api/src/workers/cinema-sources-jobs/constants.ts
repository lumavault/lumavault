import type { QualityPreset } from '#/lib/addons/index.js'

// How often the candidate worker puts back expired leases and ranks queued jobs.
export const CANDIDATE_INTERVAL_MS = 30_000

// Queued jobs ranked per pass. Each asks every enabled source, so passes stay short.
export const CANDIDATE_BATCH_SIZE = 20

// Ranked candidates stored per job, matching the 3 attempts a job gets.
export const STORED_CANDIDATE_COUNT = 3

// Reasons a job ends Unavailable, shown in the Portal's Downloads card.
export const NO_LOOKUP_REASON =
  'Sources cannot look up this title because it has no IMDb ID.'
export const NO_ACCEPTABLE_CANDIDATE_REASON =
  'No source offered an acceptable copy.'

// The preset When ready jobs rank by until the Super-Admin setting from D.8 replaces it.
export const WHEN_READY_PRESET = '1080p' satisfies QualityPreset
