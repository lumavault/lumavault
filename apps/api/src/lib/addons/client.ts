import { TtlCache } from '#/lib/cache.js'
import { retryHttp } from '#/lib/retry.js'

import { createAddressGuard } from './address.js'
import {
  CINEMETA_CACHE_MAX_ENTRIES,
  CINEMETA_CACHE_TTL_MS,
  CINEMETA_MAX_RESPONSE_BYTES,
  DEFAULT_ADDON_MAX_REDIRECTS,
  DEFAULT_ADDON_MAX_RESPONSE_BYTES,
  DEFAULT_ADDON_TIMEOUT_MS,
  DEFAULT_CINEMETA_URL,
  IMDB_ID_RE,
  MANIFEST_PATH_SUFFIX,
  META_RESOURCE,
  STREAM_RESOURCE,
} from './constants.js'
import {
  defaultResolver,
  guardedGet,
  parseUrl,
  type GuardedGetOptions,
} from './http.js'
import {
  normalizeEpisodes,
  normalizeManifest,
  normalizeStreams,
} from './normalize.js'
import {
  AddonError,
  type AddonClient,
  type AddonClientOptions,
  type AddonEpisode,
  type AddonStreamTarget,
} from './types.js'

export function createAddonClient(
  options: AddonClientOptions = {},
): AddonClient {
  const getOptions: GuardedGetOptions = {
    guard: createAddressGuard(options.allowList),
    resolve: options.resolve ?? defaultResolver,
    timeoutMs: options.timeoutMs ?? DEFAULT_ADDON_TIMEOUT_MS,
    maxResponseBytes:
      options.maxResponseBytes ?? DEFAULT_ADDON_MAX_RESPONSE_BYTES,
    maxRedirects: options.maxRedirects ?? DEFAULT_ADDON_MAX_REDIRECTS,
  }
  const retryOptions = {
    maxRetries: options.maxRetries,
    initialBackoffMs: options.initialBackoffMs,
    maxBackoffMs: options.maxBackoffMs,
    sleep: options.sleep,
    now: options.now,
  }
  const cinemetaUrl = (options.cinemetaUrl ?? DEFAULT_CINEMETA_URL).replace(
    /\/+$/,
    '',
  )
  const seriesEpisodes = new TtlCache<string, AddonEpisode[]>(
    CINEMETA_CACHE_TTL_MS,
    CINEMETA_CACHE_MAX_ENTRIES,
    options.now,
  )

  async function getJson(
    url: URL,
    maxResponseBytes = getOptions.maxResponseBytes,
  ): Promise<unknown> {
    const res = await retryHttp(
      () => guardedGet(url, { ...getOptions, maxResponseBytes }),
      retryOptions,
    )
    if (!res.ok) {
      await res.body?.cancel()
      throw new AddonError(
        'unavailable',
        `Add-on request failed with status ${res.status}`,
        { status: res.status },
      )
    }
    try {
      return await res.json()
    } catch (err) {
      throw new AddonError('invalid', 'Add-on returned invalid JSON', {
        status: res.status,
        cause: err,
      })
    }
  }

  return {
    async getManifest(manifestUrl) {
      return normalizeManifest(await getJson(parseManifestUrl(manifestUrl)))
    },

    async getStreams(manifestUrl, target) {
      const manifest = parseManifestUrl(manifestUrl)
      const base = manifest.pathname.slice(0, -MANIFEST_PATH_SUFFIX.length)
      const url = new URL(
        `${base}/${STREAM_RESOURCE}/${target.kind}/${streamId(target)}.json`,
        manifest.origin,
      )
      return normalizeStreams(
        await getJson(url),
        target.title,
        target.kind === 'movie' ? target.year : null,
        target.kind === 'series' ? target.episodeTitles : null,
      )
    },

    async getSeriesEpisodes(imdbId) {
      if (!IMDB_ID_RE.test(imdbId)) {
        throw new AddonError('invalid', 'Not a valid IMDb ID')
      }
      const cached = seriesEpisodes.get(imdbId)
      if (cached) {
        return cached.value
      }
      const url = parseUrl(
        `${cinemetaUrl}/${META_RESOURCE}/series/${imdbId}.json`,
      )
      const episodes = normalizeEpisodes(
        await getJson(url, CINEMETA_MAX_RESPONSE_BYTES),
      )
      // An empty list is not kept, so a series Cinemeta adds later is picked up.
      if (episodes.length > 0) {
        seriesEpisodes.set(imdbId, episodes)
      }
      return episodes
    },
  }
}

function parseManifestUrl(input: string): URL {
  const url = parseUrl(input.trim())
  if (!url.pathname.endsWith(MANIFEST_PATH_SUFFIX)) {
    throw new AddonError('invalid', 'Add-on link must end in /manifest.json')
  }
  return url
}

// Stremio names a series episode as imdbId:season:episode.
function streamId(target: AddonStreamTarget): string {
  if (!IMDB_ID_RE.test(target.imdbId)) {
    throw new AddonError('invalid', 'Not a valid IMDb ID')
  }
  if (target.kind === 'movie') {
    return target.imdbId
  }
  if (
    !Number.isInteger(target.season) ||
    target.season < 0 ||
    !Number.isInteger(target.episode) ||
    target.episode < 1
  ) {
    throw new AddonError('invalid', 'Not a valid season and episode')
  }
  return `${target.imdbId}:${target.season}:${target.episode}`
}
