// How often the candidate worker puts back expired leases and ranks queued jobs.
export const CANDIDATE_INTERVAL_MS = 30_000

// Queued jobs ranked per pass. Each asks every enabled source, so passes stay short.
export const CANDIDATE_BATCH_SIZE = 20

// Reasons a job ends Unavailable, shown in the Portal's Downloads card.
export const NO_LOOKUP_REASON =
  'Sources cannot look up this title because it has no IMDb ID.'
export const NO_ACCEPTABLE_CANDIDATE_REASON =
  'No source offered an acceptable copy.'
