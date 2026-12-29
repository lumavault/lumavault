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

// Details kept per title, matching the approved Cinema Discovery defaults.
export const DETAILS_CAST_LIMIT = 12
export const DETAILS_TRAILER_LIMIT = 3
export const DETAILS_SIMILAR_LIMIT = 20

// Sections folded into the single details request. Movies read release dates for the age rating
// and plain credits; series read content ratings and whole-run aggregate credits.
export const MOVIE_APPEND_TO_RESPONSE =
  'credits,release_dates,videos,recommendations,similar'
export const SERIES_APPEND_TO_RESPONSE =
  'aggregate_credits,content_ratings,videos,recommendations,similar'

// Videos are listed in these languages. TMDB's default is English only, which hides trailers
// for titles whose original language is not English.
export const VIDEO_LANGUAGE_ENGLISH = 'en'

export const AGE_RATING_COUNTRY = 'US'
// TMDB release date type 3 is the theatrical release, the one the MPA rating belongs to.
export const RELEASE_TYPE_THEATRICAL = 3

export const YOUTUBE_SITE = 'YouTube'
export const VIDEO_TYPE_TRAILER = 'Trailer'
export const VIDEO_TYPE_TEASER = 'Teaser'
export const CREW_JOB_DIRECTOR = 'Director'

// TMDB lists some TV genres as combined entries that do not exist for movies. Each maps onto
// the movie genres so one genre filter covers both. Other TV genres keep their own ID.
export const SERIES_GENRE_MAP: Readonly<
  Record<number, readonly { tmdbId: number; name: string }[]>
> = {
  // Action & Adventure
  10759: [
    { tmdbId: 28, name: 'Action' },
    { tmdbId: 12, name: 'Adventure' },
  ],
  // Sci-Fi & Fantasy
  10765: [
    { tmdbId: 878, name: 'Science Fiction' },
    { tmdbId: 14, name: 'Fantasy' },
  ],
  // War & Politics
  10768: [{ tmdbId: 10752, name: 'War' }],
}

// Sort position for cast with no billing order; finite so comparisons never give NaN.
export const DETAILS_MISSING_ORDER = Number.MAX_SAFE_INTEGER

// Title details read when a page opens are kept briefly, so repeat opens and Retry cost no call.
export const TITLE_DETAILS_CACHE_TTL_MS = 10 * 60 * 1000
export const TITLE_DETAILS_CACHE_MAX_ENTRIES = 1_000

// A series' production status as Cinema keeps it. TMDB sends these as display strings.
export const TMDB_SERIES_STATUSES = [
  'returning',
  'planned',
  'in_production',
  'ended',
  'canceled',
  'pilot',
] as const

export const TMDB_SERIES_STATUS_NAMES: ReadonlyMap<
  string,
  (typeof TMDB_SERIES_STATUSES)[number]
> = new Map([
  ['Returning Series', 'returning'],
  ['Planned', 'planned'],
  ['In Production', 'in_production'],
  ['Ended', 'ended'],
  ['Canceled', 'canceled'],
  ['Pilot', 'pilot'],
])
