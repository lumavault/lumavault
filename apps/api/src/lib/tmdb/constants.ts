// IMDb IDs for a TMDB title never change, so lookups are cached for a day.
export const IMDB_ID_CACHE_TTL_MS = 24 * 60 * 60 * 1000

// Upper bound on cached IMDb ID lookups; the oldest entry is evicted when full.
export const IMDB_ID_CACHE_MAX_ENTRIES = 10_000

// A title's original language never changes, so lookups are cached as long as IMDb IDs.
export const ORIGINAL_LANGUAGE_CACHE_TTL_MS = IMDB_ID_CACHE_TTL_MS
export const ORIGINAL_LANGUAGE_CACHE_MAX_ENTRIES = IMDB_ID_CACHE_MAX_ENTRIES

// TMDB marks titles with no spoken language as xx.
export const TMDB_NO_LANGUAGE = 'xx'

// TMDB language codes that are not ISO 639-1, mapped to the code add-on parsing uses.
// TMDB uses cn for Cantonese, which add-ons tag as Chinese.
export const TMDB_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  cn: 'zh',
}
