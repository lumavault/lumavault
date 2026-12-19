// How often the details worker looks for titles whose TMDB details are due.
export const DETAILS_INTERVAL_MS = 30_000

// Titles fetched per run. This cap is the backfill's pacing: it bounds TMDB requests per minute.
export const DETAILS_BATCH_SIZE = 20
