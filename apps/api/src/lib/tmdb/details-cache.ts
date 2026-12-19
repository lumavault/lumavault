import { TtlCache } from '#/lib/cache.js'

import {
  TITLE_DETAILS_CACHE_MAX_ENTRIES,
  TITLE_DETAILS_CACHE_TTL_MS,
} from './constants.js'
import type { TmdbClient, TmdbMediaKind, TmdbTitleDetails } from './types.js'

/** Reads full TMDB details for one title through a short in-memory cache. */
export interface TmdbTitleDetailsCache {
  /** The title's details, or null when TMDB does not know it. Failures throw and are not cached. */
  get(kind: TmdbMediaKind, tmdbId: number): Promise<TmdbTitleDetails | null>
}

export function createTitleDetailsCache(
  tmdb: TmdbClient,
  options: { now?: () => number } = {},
): TmdbTitleDetailsCache {
  const cache = new TtlCache<string, TmdbTitleDetails | null>(
    TITLE_DETAILS_CACHE_TTL_MS,
    TITLE_DETAILS_CACHE_MAX_ENTRIES,
    options.now,
  )
  return {
    async get(kind, tmdbId) {
      const key = `${kind}:${tmdbId}`
      const cached = cache.get(key)
      if (cached) {
        return cached.value
      }
      // The original language is cached for a day and lets trailers in that language through.
      const details =
        kind === 'movie'
          ? await tmdb.getMovieTitleDetails(tmdbId, {
              originalLanguage: await tmdb.getMovieOriginalLanguage(tmdbId),
            })
          : await tmdb.getSeriesTitleDetails(tmdbId, {
              originalLanguage: await tmdb.getSeriesOriginalLanguage(tmdbId),
            })
      cache.set(key, details)
      return details
    },
  }
}

const shared = new WeakMap<TmdbClient, TmdbTitleDetailsCache>()

/** The one details cache for this TMDB client, so every caller in the process shares it. */
export function sharedTitleDetailsCache(
  tmdb: TmdbClient,
): TmdbTitleDetailsCache {
  let cache = shared.get(tmdb)
  if (!cache) {
    cache = createTitleDetailsCache(tmdb)
    shared.set(tmdb, cache)
  }
  return cache
}
