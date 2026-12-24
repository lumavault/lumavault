export const DEFAULT_TMDB_BASE_URL = 'https://api.themoviedb.org/3'
export const DEFAULT_TIMEOUT_MS = 10_000

export type TmdbMediaKind = 'movie' | 'series'

export type TmdbErrorReason = 'not_configured' | 'rate_limited' | 'unavailable'

/** Typed failure returned by TMDB lookups so callers can map directly to CatalogErrorReason. */
export class TmdbError extends Error {
  readonly reason: TmdbErrorReason
  readonly status?: number

  constructor(
    reason: TmdbErrorReason,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, { cause: options?.cause })
    this.name = 'TmdbError'
    this.reason = reason
    this.status = options?.status
  }
}

export interface TmdbSearchResult {
  tmdbId: number
  kind: TmdbMediaKind
  title: string
  overview: string
  /** Release year for movies, or first air year for series. Null when unknown. */
  releaseYear: number | null
  /** Relative TMDB image paths, never sent to clients as TMDB links. */
  posterPath: string | null
  backdropPath: string | null
}

export interface TmdbMovieDetails {
  tmdbId: number
  title: string
  overview: string
  releaseYear: number | null
  /** ISO-8601 date (YYYY-MM-DD) of the primary release, or null when unknown. */
  releaseDate: string | null
  runtimeMinutes: number | null
  posterPath: string | null
  backdropPath: string | null
  /** ISO 639-1 code, or null when TMDB has none. */
  originalLanguage: string | null
}

export interface TmdbSeasonSummary {
  seasonNumber: number
  name: string
  episodeCount: number
  /** ISO-8601 date (YYYY-MM-DD), or null when unknown. */
  airDate: string | null
}

export interface TmdbSeriesDetails {
  tmdbId: number
  title: string
  overview: string
  firstAirYear: number | null
  posterPath: string | null
  backdropPath: string | null
  /** ISO 639-1 code, or null when TMDB has none. */
  originalLanguage: string | null
  seasons: TmdbSeasonSummary[]
}

export interface TmdbEpisodeDetails {
  tmdbId: number
  episodeNumber: number
  title: string
  overview: string
  /** ISO-8601 date (YYYY-MM-DD), or null when unknown. */
  airDate: string | null
  runtimeMinutes: number | null
  stillPath: string | null
}

export interface TmdbSeasonDetails {
  tmdbSeriesId: number
  seasonNumber: number
  episodes: TmdbEpisodeDetails[]
}

export interface TmdbGenre {
  tmdbId: number
  name: string
}

export interface TmdbPerson {
  tmdbId: number
  name: string
  /** Relative TMDB image path, or null when TMDB has no photo. */
  profilePath: string | null
}

export interface TmdbCastMember extends TmdbPerson {
  /** Empty when TMDB lists no character. */
  character: string
}

export interface TmdbTrailer {
  /** YouTube video key. */
  key: string
  name: string
}

export interface TmdbSimilarTitle {
  tmdbId: number
  kind: TmdbMediaKind
  title: string
  overview: string
  releaseYear: number | null
  posterPath: string | null
  backdropPath: string | null
}

/** Everything Cinema Discovery stores for one title, from a single TMDB request. */
export interface TmdbTitleDetails {
  tmdbId: number
  /** Empty when TMDB sent none. */
  title: string
  overview: string
  /** Release year for movies, or first air year for series. Null when unknown. */
  releaseYear: number | null
  posterPath: string | null
  backdropPath: string | null
  /** Series genres that have a movie equivalent are mapped onto it; the rest keep their own ID. */
  genres: TmdbGenre[]
  /** US age rating such as PG-13 or TV-MA, or null when there is none. */
  ageRating: string | null
  /** TMDB vote average, or null when nobody has voted. */
  score: number | null
  /** First 12 billed (movies) or most episodes across the run (series). */
  cast: TmdbCastMember[]
  /** Directors for a movie, creators for a series. */
  crew: TmdbPerson[]
  /** Official YouTube trailers newest first, or teasers when there are no trailers. */
  trailers: TmdbTrailer[]
  /** Recommendations first, topped up from similar titles, up to 20. */
  similar: TmdbSimilarTitle[]
  /** Every season of a series, specials included, in TMDB's order. Empty for a movie. */
  seasons: TmdbSeasonSummary[]
}

export interface TmdbAlternativeTitle {
  title: string
  /** Upper-case ISO 3166-1 code of the country that uses this title. */
  country: string
}

/** Every name a title goes by and where it was made, from a single TMDB request. */
export interface TmdbTitleNames {
  tmdbId: number
  title: string
  /** Release year for movies, or first air year for series. Null when unknown. */
  releaseYear: number | null
  /** The title in its original language, or null when TMDB sent none. */
  originalTitle: string | null
  /** Titles from every country, in TMDB's order. */
  alternativeTitles: TmdbAlternativeTitle[]
  /** Upper-case ISO 3166-1 codes of the countries the title was made in. */
  originCountries: string[]
  /** Every season of a series, specials included, in TMDB's order. Empty for a movie. */
  seasons: TmdbSeasonSummary[]
}

export interface TmdbTitleDetailsOptions {
  /** ISO 639-1 original language of the title, so its trailers are included besides English ones. */
  originalLanguage?: string | null
}

/** Server-side client for TMDB metadata lookups. Keeps API credentials off clients. */
export interface TmdbClient {
  /** Searches TMDB for movies, TV series, or both when kind is omitted. */
  search(query: string, kind?: TmdbMediaKind): Promise<TmdbSearchResult[]>
  /** Fetches details for one movie, or null when TMDB reports 404. */
  getMovie(tmdbId: number): Promise<TmdbMovieDetails | null>
  /** Fetches details and season summaries for one TV series, or null when TMDB reports 404. */
  getSeries(tmdbId: number): Promise<TmdbSeriesDetails | null>
  /** Fetches full details for one movie in one request, or null when TMDB reports 404. */
  getMovieTitleDetails(
    tmdbId: number,
    options?: TmdbTitleDetailsOptions,
  ): Promise<TmdbTitleDetails | null>
  /** Fetches full details for one TV series in one request, or null when TMDB reports 404. */
  getSeriesTitleDetails(
    tmdbId: number,
    options?: TmdbTitleDetailsOptions,
  ): Promise<TmdbTitleDetails | null>
  /** Fetches a movie's names and origin countries in one request, or null when TMDB reports 404. */
  getMovieNames(tmdbId: number): Promise<TmdbTitleNames | null>
  /** Fetches a TV series' names, origin countries and seasons in one request, or null when TMDB reports 404. */
  getSeriesNames(tmdbId: number): Promise<TmdbTitleNames | null>
  /** Fetches episodes for one season of a TV series, or null when TMDB reports 404. */
  getSeason(
    tmdbSeriesId: number,
    seasonNumber: number,
  ): Promise<TmdbSeasonDetails | null>
  /** Fetches a movie's IMDb ID (tt followed by digits), or null when it has none or TMDB reports 404. Cached in memory. */
  getMovieImdbId(tmdbId: number): Promise<string | null>
  /** Fetches a TV series' IMDb ID (tt followed by digits), or null when it has none or TMDB reports 404. Cached in memory. */
  getSeriesImdbId(tmdbSeriesId: number): Promise<string | null>
  /** Fetches a movie's original language as an ISO 639-1 code, or null when unknown or TMDB reports 404. Cached in memory. */
  getMovieOriginalLanguage(tmdbId: number): Promise<string | null>
  /** Fetches a TV series' original language as an ISO 639-1 code, or null when unknown or TMDB reports 404. Cached in memory. */
  getSeriesOriginalLanguage(tmdbSeriesId: number): Promise<string | null>
}

export interface TmdbClientOptions {
  apiKey?: string
  baseUrl?: string
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  maxRetries?: number
  initialBackoffMs?: number
  maxBackoffMs?: number
  timeoutMs?: number
}
