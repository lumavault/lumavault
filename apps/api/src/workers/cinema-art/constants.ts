// How often the background art worker sweeps for titles and people needing TMDB art synced.
export const ART_SYNC_INTERVAL_MS = 30_000

// Catalog rows fetched per keyset page during one art sweep.
export const ART_SYNC_BATCH_SIZE = 50

// Failed copies in a row after which a slot whose image returned 404 is not tried again
// until TMDB reports a different path. About half an hour with the failure backoff.
export const ART_GIVE_UP_FAILURES = 5

// Public TMDB image CDN base URL. Image fetches require no API key.
export const DEFAULT_TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p'

// TMDB image size tiers: copy highest-resolution originals by default.
export const TMDB_POSTER_SIZE = 'original'
export const TMDB_BACKDROP_SIZE = 'original'
export const TMDB_STILL_SIZE = 'original'

// People photos are shown small, so they use TMDB's medium portrait size, not the original.
export const TMDB_PHOTO_SIZE = 'w185'

// Largest fixed TMDB size per slot, used only if an original image exceeds MAX_ART_IMAGE_BYTES.
export const TMDB_POSTER_FALLBACK_SIZE = 'w780'
export const TMDB_BACKDROP_FALLBACK_SIZE = 'w1280'
export const TMDB_STILL_FALLBACK_SIZE = 'w300'

export const TMDB_ART_SIZES = {
  poster: TMDB_POSTER_SIZE,
  backdrop: TMDB_BACKDROP_SIZE,
  still: TMDB_STILL_SIZE,
  photo: TMDB_PHOTO_SIZE,
} as const

export const TMDB_ART_FALLBACK_SIZES = {
  poster: TMDB_POSTER_FALLBACK_SIZE,
  backdrop: TMDB_BACKDROP_FALLBACK_SIZE,
  still: TMDB_STILL_FALLBACK_SIZE,
  photo: TMDB_PHOTO_SIZE,
} as const

// Timeout for each outbound TMDB image request.
export const ART_FETCH_TIMEOUT_MS = 15_000

// Upper bound on a single downloaded art image so a runaway response cannot exhaust server memory.
export const MAX_ART_IMAGE_BYTES = 25 * 1024 * 1024

// Safe raster image MIME types accepted from the TMDB image CDN (excludes SVG and HTML).
export const ALLOWED_ART_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
])

export const ART_EXTENSION_MIME_TYPES: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
}

export const ART_MIME_DEFAULT_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
}
