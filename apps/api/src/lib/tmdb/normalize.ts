import type { z } from 'zod'

import {
  AGE_RATING_COUNTRY,
  CREW_JOB_DIRECTOR,
  DETAILS_CAST_LIMIT,
  DETAILS_MISSING_ORDER,
  DETAILS_SIMILAR_LIMIT,
  DETAILS_TRAILER_LIMIT,
  RELEASE_TYPE_THEATRICAL,
  SERIES_GENRE_MAP,
  TMDB_LANGUAGE_ALIASES,
  TMDB_NO_LANGUAGE,
  VIDEO_TYPE_TEASER,
  VIDEO_TYPE_TRAILER,
  YOUTUBE_SITE,
} from './constants.js'
import {
  externalIdsSchema,
  movieDetailsSchema,
  movieFullDetailsSchema,
  movieNamesSchema,
  movieSearchItemSchema,
  originalLanguageSchema,
  searchEnvelopeSchema,
  seasonDetailsSchema,
  seasonSummarySchema,
  seriesDetailsSchema,
  seriesFullDetailsSchema,
  seriesNamesSchema,
  tvSearchItemSchema,
} from './schemas.js'
import {
  TmdbError,
  type TmdbAlternativeTitle,
  type TmdbCastMember,
  type TmdbGenre,
  type TmdbMediaKind,
  type TmdbMovieDetails,
  type TmdbPerson,
  type TmdbSearchResult,
  type TmdbSeasonDetails,
  type TmdbSeasonSummary,
  type TmdbSeriesDetails,
  type TmdbSimilarTitle,
  type TmdbTitleDetails,
  type TmdbTitleNames,
  type TmdbTrailer,
} from './types.js'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const IMDB_ID_RE = /^tt\d+$/
const YEAR_PREFIX_RE = /^(\d{4})/
const LANGUAGE_CODE_RE = /^[a-z]{2}$/
const COUNTRY_CODE_RE = /^[A-Z]{2}$/

export function normalizeSearchResults(
  body: unknown,
  kind?: TmdbMediaKind,
): TmdbSearchResult[] {
  const parsed = parseOrUnavailable(searchEnvelopeSchema, body)

  if (kind === 'movie') {
    return parsed.results.map((raw) =>
      toMovieSearchResult(parseOrUnavailable(movieSearchItemSchema, raw)),
    )
  }
  if (kind === 'series') {
    return parsed.results.map((raw) =>
      toSeriesSearchResult(parseOrUnavailable(tvSearchItemSchema, raw)),
    )
  }

  const results: TmdbSearchResult[] = []
  for (const raw of parsed.results) {
    if (typeof raw !== 'object' || raw === null) {
      continue
    }
    const mediaType = (raw as { media_type?: unknown }).media_type
    if (mediaType === 'movie') {
      results.push(
        toMovieSearchResult(parseOrUnavailable(movieSearchItemSchema, raw)),
      )
    } else if (mediaType === 'tv') {
      results.push(
        toSeriesSearchResult(parseOrUnavailable(tvSearchItemSchema, raw)),
      )
    }
  }
  return results
}

export function normalizeMovieDetails(body: unknown): TmdbMovieDetails {
  const movie = parseOrUnavailable(movieDetailsSchema, body)
  return {
    tmdbId: movie.id,
    title: movie.title,
    overview: movie.overview ?? '',
    releaseYear: parseYear(movie.release_date),
    releaseDate: parseIsoDate(movie.release_date),
    runtimeMinutes: parsePositiveMinutes(movie.runtime),
    posterPath: parseRelativePath(movie.poster_path),
    backdropPath: parseRelativePath(movie.backdrop_path),
    originalLanguage: parseLanguageCode(movie.original_language),
  }
}

export function normalizeSeriesDetails(body: unknown): TmdbSeriesDetails {
  const series = parseOrUnavailable(seriesDetailsSchema, body)
  return {
    tmdbId: series.id,
    title: series.name,
    overview: series.overview ?? '',
    firstAirYear: parseYear(series.first_air_date),
    posterPath: parseRelativePath(series.poster_path),
    backdropPath: parseRelativePath(series.backdrop_path),
    originalLanguage: parseLanguageCode(series.original_language),
    seasons: series.seasons.map(toSeasonSummary),
  }
}

function toSeasonSummary(
  season: z.infer<typeof seasonSummarySchema>,
): TmdbSeasonSummary {
  return {
    seasonNumber: season.season_number,
    name: season.name ?? '',
    episodeCount: season.episode_count,
    airDate: parseIsoDate(season.air_date),
  }
}

export function normalizeSeasonDetails(
  tmdbSeriesId: number,
  seasonNumber: number,
  body: unknown,
): TmdbSeasonDetails {
  const season = parseOrUnavailable(seasonDetailsSchema, body)
  return {
    tmdbSeriesId,
    seasonNumber: season.season_number ?? seasonNumber,
    episodes: season.episodes.map((ep) => ({
      tmdbId: ep.id,
      episodeNumber: ep.episode_number,
      title: ep.name ?? '',
      overview: ep.overview ?? '',
      airDate: parseIsoDate(ep.air_date),
      runtimeMinutes: parsePositiveMinutes(ep.runtime),
      stillPath: parseRelativePath(ep.still_path),
    })),
  }
}

type MovieFull = z.infer<typeof movieFullDetailsSchema>
type SeriesFull = z.infer<typeof seriesFullDetailsSchema>
type Video = NonNullable<MovieFull['videos']>['results'][number]
type ReleaseCountry = NonNullable<MovieFull['release_dates']>['results'][number]
type PersonFields = {
  id: number
  name: string
  profile_path?: string | null | undefined
}

export function normalizeMovieTitleDetails(body: unknown): TmdbTitleDetails {
  const movie = parseOrUnavailable(movieFullDetailsSchema, body)
  const cast = [...(movie.credits?.cast ?? [])].sort(
    (a, b) =>
      (a.order ?? DETAILS_MISSING_ORDER) - (b.order ?? DETAILS_MISSING_ORDER),
  )
  return {
    tmdbId: movie.id,
    title: movie.title?.trim() ?? '',
    overview: movie.overview ?? '',
    releaseYear: parseYear(movie.release_date),
    posterPath: parseRelativePath(movie.poster_path),
    backdropPath: parseRelativePath(movie.backdrop_path),
    genres: movie.genres.map((g) => ({ tmdbId: g.id, name: g.name })),
    ageRating: movieAgeRating(movie.release_dates?.results ?? []),
    score: parseScore(movie.vote_average, movie.vote_count),
    cast: toCast(cast),
    crew: uniquePeople(
      (movie.credits?.crew ?? []).filter((c) => c.job === CREW_JOB_DIRECTOR),
    ),
    trailers: toTrailers(movie.videos?.results ?? []),
    similar: toSimilarTitles('movie', [
      ...(movie.recommendations?.results ?? []),
      ...(movie.similar?.results ?? []),
    ]),
    seasons: [],
  }
}

export function normalizeSeriesTitleDetails(body: unknown): TmdbTitleDetails {
  const series = parseOrUnavailable(seriesFullDetailsSchema, body)
  // Array.sort is stable, so equal episode counts keep TMDB's billing order.
  const cast = [...(series.aggregate_credits?.cast ?? [])]
    .sort(
      (a, b) =>
        (a.order ?? DETAILS_MISSING_ORDER) - (b.order ?? DETAILS_MISSING_ORDER),
    )
    .sort((a, b) => (b.total_episode_count ?? 0) - (a.total_episode_count ?? 0))
  return {
    tmdbId: series.id,
    title: series.name?.trim() ?? '',
    overview: series.overview ?? '',
    releaseYear: parseYear(series.first_air_date),
    posterPath: parseRelativePath(series.poster_path),
    backdropPath: parseRelativePath(series.backdrop_path),
    genres: mapSeriesGenres(series.genres),
    ageRating: seriesAgeRating(series.content_ratings?.results ?? []),
    score: parseScore(series.vote_average, series.vote_count),
    cast: toCast(cast.map((c) => ({ ...c, character: topCharacter(c.roles) }))),
    crew: uniquePeople(series.created_by),
    trailers: toTrailers(series.videos?.results ?? []),
    similar: toSimilarTitles('series', [
      ...(series.recommendations?.results ?? []),
      ...(series.similar?.results ?? []),
    ]),
    seasons: series.seasons.map(toSeasonSummary),
  }
}

function mapSeriesGenres(genres: { id: number; name: string }[]): TmdbGenre[] {
  const seen = new Set<number>()
  const out: TmdbGenre[] = []
  for (const genre of genres) {
    const mapped = SERIES_GENRE_MAP[genre.id] ?? [
      { tmdbId: genre.id, name: genre.name },
    ]
    for (const entry of mapped) {
      if (!seen.has(entry.tmdbId)) {
        seen.add(entry.tmdbId)
        out.push({ tmdbId: entry.tmdbId, name: entry.name })
      }
    }
  }
  return out
}

// Prefers the theatrical release's certification, then any non-empty one.
function movieAgeRating(results: ReleaseCountry[]): string | null {
  const us = results.filter((r) => r.iso_3166_1 === AGE_RATING_COUNTRY)
  const entries = us.flatMap((r) => r.release_dates)
  const theatrical = entries.find(
    (e) => e.type === RELEASE_TYPE_THEATRICAL && e.certification?.trim(),
  )
  const any = theatrical ?? entries.find((e) => e.certification?.trim())
  return any?.certification?.trim() || null
}

function seriesAgeRating(
  results: { iso_3166_1: string; rating?: string | null | undefined }[],
): string | null {
  const us = results.find(
    (r) => r.iso_3166_1 === AGE_RATING_COUNTRY && r.rating?.trim(),
  )
  return us?.rating?.trim() || null
}

function parseScore(
  average: number | null | undefined,
  count: number | null | undefined,
): number | null {
  if (!count || count <= 0 || typeof average !== 'number') {
    return null
  }
  return Number.isFinite(average) ? average : null
}

function toPerson(p: PersonFields): TmdbPerson {
  return {
    tmdbId: p.id,
    name: p.name,
    profilePath: parseRelativePath(p.profile_path),
  }
}

function uniquePeople(people: PersonFields[]): TmdbPerson[] {
  const seen = new Set<number>()
  return people.flatMap((p) => {
    if (seen.has(p.id)) {
      return []
    }
    seen.add(p.id)
    return [toPerson(p)]
  })
}

function toCast(
  members: (PersonFields & { character?: string | null | undefined })[],
): TmdbCastMember[] {
  const seen = new Set<number>()
  const out: TmdbCastMember[] = []
  for (const m of members) {
    if (seen.has(m.id)) {
      continue
    }
    seen.add(m.id)
    out.push({ ...toPerson(m), character: m.character?.trim() ?? '' })
    if (out.length === DETAILS_CAST_LIMIT) {
      break
    }
  }
  return out
}

// The role played in the most episodes is the one shown.
function topCharacter(
  roles: {
    character?: string | null | undefined
    episode_count?: number | null | undefined
  }[],
): string {
  const named = roles.filter((r) => r.character?.trim())
  const top = [...named].sort(
    (a, b) => (b.episode_count ?? 0) - (a.episode_count ?? 0),
  )[0]
  return top?.character?.trim() ?? ''
}

function toTrailers(videos: Video[]): TmdbTrailer[] {
  const newestFirst = (a: Video, b: Video) =>
    (b.published_at ?? '').localeCompare(a.published_at ?? '')
  const official = videos.filter(
    (v) => v.site === YOUTUBE_SITE && v.official === true,
  )
  const ofType = (type: string) =>
    official.filter((v) => v.type === type).sort(newestFirst)
  const trailers = ofType(VIDEO_TYPE_TRAILER)
  const chosen = trailers.length > 0 ? trailers : ofType(VIDEO_TYPE_TEASER)
  const seen = new Set<string>()
  const out: TmdbTrailer[] = []
  for (const v of chosen) {
    if (seen.has(v.key)) {
      continue
    }
    seen.add(v.key)
    out.push({ key: v.key, name: v.name?.trim() ?? '' })
    if (out.length === DETAILS_TRAILER_LIMIT) {
      break
    }
  }
  return out
}

// Input is recommendations followed by similar titles; the first occurrence of an ID wins.
function toSimilarTitles(
  kind: TmdbMediaKind,
  items: (
    | {
        id: number
        title: string
        release_date?: string | null | undefined
        overview?: string | null | undefined
        poster_path?: string | null | undefined
        backdrop_path?: string | null | undefined
      }
    | {
        id: number
        name: string
        first_air_date?: string | null | undefined
        overview?: string | null | undefined
        poster_path?: string | null | undefined
        backdrop_path?: string | null | undefined
      }
  )[],
): TmdbSimilarTitle[] {
  const seen = new Set<number>()
  const out: TmdbSimilarTitle[] = []
  for (const item of items) {
    if (seen.has(item.id)) {
      continue
    }
    seen.add(item.id)
    const isMovie = 'title' in item
    out.push({
      tmdbId: item.id,
      kind,
      title: isMovie ? item.title : item.name,
      overview: item.overview ?? '',
      releaseYear: parseYear(isMovie ? item.release_date : item.first_air_date),
      posterPath: parseRelativePath(item.poster_path),
      backdropPath: parseRelativePath(item.backdrop_path),
    })
    if (out.length === DETAILS_SIMILAR_LIMIT) {
      break
    }
  }
  return out
}

export function normalizeMovieNames(body: unknown): TmdbTitleNames {
  const movie = parseOrUnavailable(movieNamesSchema, body)
  return {
    tmdbId: movie.id,
    title: movie.title,
    releaseYear: parseYear(movie.release_date),
    originalTitle: movie.original_title?.trim() || null,
    alternativeTitles: toAlternativeTitles(
      movie.alternative_titles?.titles ?? [],
    ),
    originCountries: movie.origin_country.flatMap(parseCountryCode),
    seasons: [],
  }
}

export function normalizeSeriesNames(body: unknown): TmdbTitleNames {
  const series = parseOrUnavailable(seriesNamesSchema, body)
  return {
    tmdbId: series.id,
    title: series.name,
    releaseYear: parseYear(series.first_air_date),
    originalTitle: series.original_name?.trim() || null,
    alternativeTitles: toAlternativeTitles(
      series.alternative_titles?.results ?? [],
    ),
    originCountries: series.origin_country.flatMap(parseCountryCode),
    seasons: series.seasons.map(toSeasonSummary),
  }
}

// An alternative title with no name or no country cannot be matched, so it is left out.
function toAlternativeTitles(
  entries: { iso_3166_1: string; title: string }[],
): TmdbAlternativeTitle[] {
  return entries.flatMap((entry) => {
    const title = entry.title.trim()
    const [country] = parseCountryCode(entry.iso_3166_1)
    return title && country ? [{ title, country }] : []
  })
}

// Returns the upper-case code in a list, or an empty list when it is not a two-letter code.
function parseCountryCode(raw: string): string[] {
  const code = raw.trim().toUpperCase()
  return COUNTRY_CODE_RE.test(code) ? [code] : []
}

// TMDB sends null or an empty string when a title has no IMDb ID.
export function normalizeImdbId(body: unknown): string | null {
  const ids = parseOrUnavailable(externalIdsSchema, body)
  const imdbId = ids.imdb_id?.trim() ?? ''
  return IMDB_ID_RE.test(imdbId) ? imdbId : null
}

// Returns an ISO 639-1 code, or null when TMDB has no usable original language.
export function normalizeOriginalLanguage(body: unknown): string | null {
  const parsed = parseOrUnavailable(originalLanguageSchema, body)
  return parseLanguageCode(parsed.original_language)
}

function parseLanguageCode(raw: string | null | undefined): string | null {
  const code = raw?.trim().toLowerCase() ?? ''
  if (!LANGUAGE_CODE_RE.test(code) || code === TMDB_NO_LANGUAGE) {
    return null
  }
  return TMDB_LANGUAGE_ALIASES[code] ?? code
}

function toMovieSearchResult(
  item: z.infer<typeof movieSearchItemSchema>,
): TmdbSearchResult {
  return {
    tmdbId: item.id,
    kind: 'movie',
    title: item.title,
    overview: item.overview ?? '',
    releaseYear: parseYear(item.release_date),
    posterPath: parseRelativePath(item.poster_path),
    backdropPath: parseRelativePath(item.backdrop_path),
  }
}

function toSeriesSearchResult(
  item: z.infer<typeof tvSearchItemSchema>,
): TmdbSearchResult {
  return {
    tmdbId: item.id,
    kind: 'series',
    title: item.name,
    overview: item.overview ?? '',
    releaseYear: parseYear(item.first_air_date),
    posterPath: parseRelativePath(item.poster_path),
    backdropPath: parseRelativePath(item.backdrop_path),
  }
}

function parseOrUnavailable<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    throw new TmdbError('unavailable', 'TMDB returned an unexpected payload', {
      cause: parsed.error,
    })
  }
  return parsed.data
}

function parseYear(date: string | null | undefined): number | null {
  if (!date) {
    return null
  }
  const match = YEAR_PREFIX_RE.exec(date.trim())
  if (!match?.[1]) {
    return null
  }
  const year = Number(match[1])
  return Number.isInteger(year) && year > 0 ? year : null
}

function parseIsoDate(date: string | null | undefined): string | null {
  if (!date) {
    return null
  }
  const trimmed = date.trim()
  return ISO_DATE_RE.test(trimmed) ? trimmed : null
}

function parsePositiveMinutes(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return Math.round(value)
}

function parseRelativePath(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return null
  }
  return trimmed
}
