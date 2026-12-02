// IMDb IDs for a TMDB title never change, so lookups are cached for a day.
export const IMDB_ID_CACHE_TTL_MS = 24 * 60 * 60 * 1000

// Upper bound on cached IMDb ID lookups; the oldest entry is evicted when full.
export const IMDB_ID_CACHE_MAX_ENTRIES = 10_000
