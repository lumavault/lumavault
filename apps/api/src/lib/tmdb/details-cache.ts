import { TtlCache } from '#/lib/cache.js'

import {
  TITLE_DETAILS_CACHE_MAX_ENTRIES,
  TITLE_DETAILS_CACHE_TTL_MS,
} from './constants.js'
import type {
  TmdbClient,
  TmdbMediaKind,
  TmdbSeasonDetails,
  TmdbTitleDetails,
} from './types.js'

/** Reads full TMDB details for one title, or one season, through a short in-memory cache. */
export interface TmdbTitleDetailsCache {
  /** The title's details, or null when TMDB does not know it. Failures throw and are not cached. */
  get(kind: TmdbMediaKind, tmdbId: number): Promise<TmdbTitleDetails | null>
  /** One season's episodes, or null when TMDB does not know it. Failures throw and are not cached. */
  getSeason(
    tmdbSeriesId: number,
    seasonNumber: number,
  ): Promise<TmdbSeasonDetails | null>
}

// Caches answers by key, and lets reads of one key that overlap share one fetch.
function cachedFetcher<V>(now: (() => number) | undefined) {
  const cache = new TtlCache<string, V>(
    TITLE_DETAILS_CACHE_TTL_MS,
    TITLE_DETAILS_CACHE_MAX_ENTRIES,
    now,
  )
  const inFlight = new Map<string, Promise<V>>()
  return (key: string, fetch: () => Promise<V>): Promise<V> => {
    const cached = cache.get(key)
    if (cached) {
      return Promise.resolve(cached.value)
    }
    let pending = inFlight.get(key)
    if (!pending) {
      pending = fetch()
        .then((value) => {
          cache.set(key, value)
          return value
        })
        .finally(() => inFlight.delete(key))
      inFlight.set(key, pending)
    }
    return pending
  }
}

export function createTitleDetailsCache(
  tmdb: TmdbClient,
  options: { now?: () => number } = {},
): TmdbTitleDetailsCache {
  const details = cachedFetcher<TmdbTitleDetails | null>(options.now)
  const seasons = cachedFetcher<TmdbSeasonDetails | null>(options.now)

  async function fetchDetails(
    kind: TmdbMediaKind,
    tmdbId: number,
  ): Promise<TmdbTitleDetails | null> {
    // The original language is cached for a day and lets trailers in that language through.
    return kind === 'movie'
      ? tmdb.getMovieTitleDetails(tmdbId, {
          originalLanguage: await tmdb.getMovieOriginalLanguage(tmdbId),
        })
      : tmdb.getSeriesTitleDetails(tmdbId, {
          originalLanguage: await tmdb.getSeriesOriginalLanguage(tmdbId),
        })
  }

  return {
    get(kind, tmdbId) {
      return details(`${kind}:${tmdbId}`, () => fetchDetails(kind, tmdbId))
    },
    getSeason(tmdbSeriesId, seasonNumber) {
      return seasons(`${tmdbSeriesId}:${seasonNumber}`, () =>
        tmdb.getSeason(tmdbSeriesId, seasonNumber),
      )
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
