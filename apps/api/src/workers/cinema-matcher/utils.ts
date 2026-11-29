import type {
  TmdbClient,
  TmdbMediaKind,
  TmdbMovieDetails,
  TmdbSearchResult,
  TmdbSeasonDetails,
  TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'

import {
  BARE_YEAR_RE,
  BRACKETED_YEAR_RE,
  EPISODE_PATTERNS,
  MAX_YEAR_LOOKAHEAD,
  MIN_ARTICLE_RELAXED_LENGTH,
  MIN_RELEASE_YEAR,
  MULTI_EPISODE_RE,
  RELEASE_TAG_RE,
  VIDEO_EXT_RE,
} from './constants.js'
import type { ParsedMediaFilename, SweepTmdbCache } from './types.js'

function cleanTitle(raw: string): string {
  return raw
    .replace(/[._]+/g, ' ')
    .replace(/[\(\[\{]\s*[\)\]\}]/g, ' ')
    .replace(/(?:^[\s\-]+|[\s\-]+$)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractTitleAndYear(
  raw: string,
  maxYear: number,
): { title: string; year: number | null } {
  for (const pattern of [BRACKETED_YEAR_RE, BARE_YEAR_RE]) {
    let best: { title: string; year: number } | null = null
    for (const match of raw.matchAll(pattern)) {
      const year = Number(match[1])
      if (year < MIN_RELEASE_YEAR || year > maxYear) {
        continue
      }
      const title = cleanTitle(raw.slice(0, match.index))
      if (title) {
        best = { title, year }
      }
    }
    if (best) {
      return best
    }
  }

  const tagMatch = RELEASE_TAG_RE.exec(raw)
  const truncated =
    tagMatch && cleanTitle(raw.slice(0, tagMatch.index))
      ? raw.slice(0, tagMatch.index)
      : raw
  const stripped = truncated.replace(/(?:\s*[\(\[][^\)\]]*[\)\]])+$/g, '')
  return { title: cleanTitle(stripped || truncated), year: null }
}

/**
 * Extracts a candidate movie or TV episode lookup from a media filename.
 * Returns null for ambiguous or unparseable names such as multi-episode files.
 */
export function parseMediaFilename(
  filename: string,
  now: () => number = Date.now,
): ParsedMediaFilename | null {
  const base = filename.replace(/^.*[/\\]/, '').trim()
  const stem = base.replace(VIDEO_EXT_RE, '').trim()
  if (!stem) {
    return null
  }

  const maxYear = new Date(now()).getUTCFullYear() + MAX_YEAR_LOOKAHEAD

  // Leave multi-episode files unmatched so a library manager can assign them explicitly.
  if (MULTI_EPISODE_RE.test(stem)) {
    return null
  }

  for (const pattern of EPISODE_PATTERNS) {
    const match = pattern.exec(stem)
    if (!match) {
      continue
    }
    const seasonNumber = Number(match[1])
    const episodeNumber = Number(match[2])
    if (
      !Number.isInteger(seasonNumber) ||
      seasonNumber < 0 ||
      !Number.isInteger(episodeNumber) ||
      episodeNumber < 1
    ) {
      return null
    }
    const prefix = stem.slice(0, match.index)
    const { title, year } = extractTitleAndYear(prefix, maxYear)
    if (!title) {
      return null
    }
    return { kind: 'episode', title, year, seasonNumber, episodeNumber }
  }

  const { title, year } = extractTitleAndYear(stem, maxYear)
  if (!title) {
    return null
  }
  return { kind: 'movie', title, year }
}

function normalizeTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function stripLeadingArticle(normalized: string): string {
  return normalized.replace(/^(?:the|a|an)\s+/, '')
}

function singleMatch<T>(items: T[]): T | null {
  return items.length === 1 ? items[0]! : null
}

/**
 * Picks a unique high-confidence TMDB search hit for a parsed filename, or null when the
 * results are missing, weak, or ambiguous.
 */
export function pickConfidentCatalogHit(
  results: readonly TmdbSearchResult[],
  parsed: ParsedMediaFilename,
): TmdbSearchResult | null {
  const expectedKind: TmdbMediaKind =
    parsed.kind === 'movie' ? 'movie' : 'series'
  const queryNorm = normalizeTitle(parsed.title)
  if (!queryNorm) {
    return null
  }
  const queryBare = stripLeadingArticle(queryNorm)
  const candidates = results.filter((r) => r.kind === expectedKind)
  const exact = candidates.filter((r) => normalizeTitle(r.title) === queryNorm)
  const relaxed = candidates.filter(
    (r) => stripLeadingArticle(normalizeTitle(r.title)) === queryBare,
  )

  if (parsed.year !== null) {
    const exactYear = exact.filter((r) => r.releaseYear === parsed.year)
    if (exactYear.length > 0) {
      return singleMatch(exactYear)
    }
    const relaxedYear = relaxed.filter((r) => r.releaseYear === parsed.year)
    if (relaxedYear.length > 0) {
      return singleMatch(relaxedYear)
    }
    const nearYear = exact.filter(
      (r) =>
        r.releaseYear !== null && Math.abs(r.releaseYear - parsed.year!) === 1,
    )
    return singleMatch(nearYear)
  }

  if (exact.length > 0) {
    return singleMatch(exact)
  }
  if (queryBare.length >= MIN_ARTICLE_RELAXED_LENGTH) {
    return singleMatch(relaxed)
  }
  return null
}

/** Scoped to a single sweep so batch-uploaded episodes of one show reuse TMDB responses. */
export function createSweepTmdbCache(tmdb: TmdbClient): SweepTmdbCache {
  const searches = new Map<string, TmdbSearchResult[]>()
  const movies = new Map<number, TmdbMovieDetails | null>()
  const series = new Map<number, TmdbSeriesDetails | null>()
  const seasons = new Map<string, TmdbSeasonDetails | null>()

  return {
    async search(query: string, kind: TmdbMediaKind) {
      const key = `${kind}:${query.toLowerCase()}`
      const cached = searches.get(key)
      if (cached) {
        return cached
      }
      const res = await tmdb.search(query, kind)
      searches.set(key, res)
      return res
    },
    async getMovie(tmdbId: number) {
      if (movies.has(tmdbId)) {
        return movies.get(tmdbId)!
      }
      const res = await tmdb.getMovie(tmdbId)
      movies.set(tmdbId, res)
      return res
    },
    async getSeries(tmdbId: number) {
      if (series.has(tmdbId)) {
        return series.get(tmdbId)!
      }
      const res = await tmdb.getSeries(tmdbId)
      series.set(tmdbId, res)
      return res
    },
    async getSeason(tmdbSeriesId: number, seasonNumber: number) {
      const key = `${tmdbSeriesId}:${seasonNumber}`
      if (seasons.has(key)) {
        return seasons.get(key)!
      }
      const res = await tmdb.getSeason(tmdbSeriesId, seasonNumber)
      seasons.set(key, res)
      return res
    },
  }
}
