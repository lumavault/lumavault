import { TtlCache } from '#/lib/cache.js'
import { retryHttp } from '#/lib/retry.js'
import { isBearerToken } from '#/lib/secrets.js'

import {
  IMDB_ID_CACHE_MAX_ENTRIES,
  IMDB_ID_CACHE_TTL_MS,
  MOVIE_APPEND_TO_RESPONSE,
  NAMES_APPEND_TO_RESPONSE,
  ORIGINAL_LANGUAGE_CACHE_MAX_ENTRIES,
  ORIGINAL_LANGUAGE_CACHE_TTL_MS,
  SERIES_APPEND_TO_RESPONSE,
  VIDEO_LANGUAGE_ENGLISH,
} from './constants.js'
import {
  normalizeImdbId,
  normalizeMovieDetails,
  normalizeMovieNames,
  normalizeMovieTitleDetails,
  normalizeOriginalLanguage,
  normalizeSearchResults,
  normalizeSeasonDetails,
  normalizeSeriesDetails,
  normalizeSeriesNames,
  normalizeSeriesTitleDetails,
} from './normalize.js'
import {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_TMDB_BASE_URL,
  TmdbError,
  type TmdbClient,
  type TmdbClientOptions,
  type TmdbTitleDetailsOptions,
} from './types.js'

export function createTmdbClient(options: TmdbClientOptions = {}): TmdbClient {
  const apiKey = options.apiKey?.trim() || undefined
  const baseUrl = (options.baseUrl ?? DEFAULT_TMDB_BASE_URL).replace(/\/+$/, '')
  const fetchFn = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const retryOptions = {
    maxRetries: options.maxRetries,
    initialBackoffMs: options.initialBackoffMs,
    maxBackoffMs: options.maxBackoffMs,
    sleep: options.sleep,
    now: options.now,
  }
  const imdbIds = new TtlCache<string, string | null>(
    IMDB_ID_CACHE_TTL_MS,
    IMDB_ID_CACHE_MAX_ENTRIES,
    options.now,
  )
  const originalLanguages = new TtlCache<string, string | null>(
    ORIGINAL_LANGUAGE_CACHE_TTL_MS,
    ORIGINAL_LANGUAGE_CACHE_MAX_ENTRIES,
    options.now,
  )

  function requireApiKey(): string {
    if (!apiKey) {
      throw new TmdbError('not_configured', 'TMDB API key is not configured')
    }
    return apiKey
  }

  async function requestJson(
    path: string,
    query: Record<string, string>,
    allowNotFound: true,
  ): Promise<unknown | null>
  async function requestJson(
    path: string,
    query: Record<string, string>,
    allowNotFound: false,
  ): Promise<unknown>
  async function requestJson(
    path: string,
    query: Record<string, string>,
    allowNotFound: boolean,
  ): Promise<unknown | null> {
    const key = requireApiKey()
    const url = new URL(`${baseUrl}${path}`)
    for (const [param, value] of Object.entries(query)) {
      url.searchParams.set(param, value)
    }

    const headers: Record<string, string> = { accept: 'application/json' }
    // TMDB v4 Read Access Tokens are JWTs sent via Bearer auth; v3 API keys use the query param.
    if (isBearerToken(key)) {
      headers.authorization = `Bearer ${key}`
    } else {
      url.searchParams.set('api_key', key)
    }

    let res: Response
    try {
      res = await retryHttp(
        () =>
          fetchFn(url, {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(timeoutMs),
          }),
        retryOptions,
      )
    } catch (err) {
      throw new TmdbError('unavailable', 'TMDB request failed', {
        cause: err,
      })
    }

    if (res.status === 429) {
      await res.body?.cancel()
      throw new TmdbError('rate_limited', 'TMDB rate limit exceeded', {
        status: 429,
      })
    }

    if (allowNotFound && res.status === 404) {
      await res.body?.cancel()
      return null
    }

    if (!res.ok) {
      await res.body?.cancel()
      throw new TmdbError(
        'unavailable',
        `TMDB request failed with status ${res.status}`,
        { status: res.status },
      )
    }

    try {
      return await res.json()
    } catch (err) {
      throw new TmdbError('unavailable', 'TMDB returned invalid JSON', {
        status: res.status,
        cause: err,
      })
    }
  }

  // Fetches one value for a title through a cache; a 404 is cached as null, failures are not.
  async function cachedLookup(
    cache: TtlCache<string, string | null>,
    path: string,
    tmdbId: number,
    normalize: (body: unknown) => string | null,
  ): Promise<string | null> {
    requireApiKey()
    if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
      return null
    }
    const cached = cache.get(path)
    if (cached) {
      return cached.value
    }
    const body = await requestJson(path, {}, true)
    const value = body === null ? null : normalize(body)
    cache.set(path, value)
    return value
  }

  function detailsQuery(
    appendToResponse: string,
    options: TmdbTitleDetailsOptions | undefined,
  ): Record<string, string> {
    const languages = [VIDEO_LANGUAGE_ENGLISH]
    const original = options?.originalLanguage?.trim().toLowerCase()
    if (original && !languages.includes(original)) {
      languages.push(original)
    }
    return {
      append_to_response: appendToResponse,
      include_video_language: languages.join(','),
    }
  }

  return {
    async search(query, kind) {
      requireApiKey()
      const trimmed = query.trim()
      if (!trimmed) {
        return []
      }

      const path =
        kind === 'movie'
          ? '/search/movie'
          : kind === 'series'
            ? '/search/tv'
            : '/search/multi'
      const body = await requestJson(
        path,
        { query: trimmed, include_adult: 'false' },
        false,
      )
      return normalizeSearchResults(body, kind)
    },

    async getMovie(tmdbId) {
      requireApiKey()
      if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
        return null
      }
      const body = await requestJson(`/movie/${tmdbId}`, {}, true)
      if (body === null) {
        return null
      }
      return normalizeMovieDetails(body)
    },

    async getSeries(tmdbId) {
      requireApiKey()
      if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
        return null
      }
      const body = await requestJson(`/tv/${tmdbId}`, {}, true)
      if (body === null) {
        return null
      }
      return normalizeSeriesDetails(body)
    },

    async getMovieTitleDetails(tmdbId, options) {
      requireApiKey()
      if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
        return null
      }
      const body = await requestJson(
        `/movie/${tmdbId}`,
        detailsQuery(MOVIE_APPEND_TO_RESPONSE, options),
        true,
      )
      return body === null ? null : normalizeMovieTitleDetails(body)
    },

    async getSeriesTitleDetails(tmdbId, options) {
      requireApiKey()
      if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
        return null
      }
      const body = await requestJson(
        `/tv/${tmdbId}`,
        detailsQuery(SERIES_APPEND_TO_RESPONSE, options),
        true,
      )
      return body === null ? null : normalizeSeriesTitleDetails(body)
    },

    async getMovieNames(tmdbId) {
      requireApiKey()
      if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
        return null
      }
      const body = await requestJson(
        `/movie/${tmdbId}`,
        { append_to_response: NAMES_APPEND_TO_RESPONSE },
        true,
      )
      return body === null ? null : normalizeMovieNames(body)
    },

    async getSeriesNames(tmdbId) {
      requireApiKey()
      if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
        return null
      }
      const body = await requestJson(
        `/tv/${tmdbId}`,
        { append_to_response: NAMES_APPEND_TO_RESPONSE },
        true,
      )
      return body === null ? null : normalizeSeriesNames(body)
    },

    async getSeason(tmdbSeriesId, seasonNumber) {
      requireApiKey()
      if (
        !Number.isInteger(tmdbSeriesId) ||
        tmdbSeriesId <= 0 ||
        !Number.isInteger(seasonNumber) ||
        seasonNumber < 0
      ) {
        return null
      }
      const body = await requestJson(
        `/tv/${tmdbSeriesId}/season/${seasonNumber}`,
        {},
        true,
      )
      if (body === null) {
        return null
      }
      return normalizeSeasonDetails(tmdbSeriesId, seasonNumber, body)
    },

    getMovieImdbId(tmdbId) {
      return cachedLookup(
        imdbIds,
        `/movie/${tmdbId}/external_ids`,
        tmdbId,
        normalizeImdbId,
      )
    },

    getSeriesImdbId(tmdbSeriesId) {
      return cachedLookup(
        imdbIds,
        `/tv/${tmdbSeriesId}/external_ids`,
        tmdbSeriesId,
        normalizeImdbId,
      )
    },

    getMovieOriginalLanguage(tmdbId) {
      return cachedLookup(
        originalLanguages,
        `/movie/${tmdbId}`,
        tmdbId,
        normalizeOriginalLanguage,
      )
    },

    getSeriesOriginalLanguage(tmdbSeriesId) {
      return cachedLookup(
        originalLanguages,
        `/tv/${tmdbSeriesId}`,
        tmdbSeriesId,
        normalizeOriginalLanguage,
      )
    },
  }
}
