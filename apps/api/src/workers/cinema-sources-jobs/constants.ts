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
