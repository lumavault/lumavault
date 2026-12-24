import type { TmdbClient } from '#/lib/tmdb/index.js'

/** A TmdbClient whose methods fail unless a test overrides them. */
export function fakeTmdbClient(
  overrides: Partial<TmdbClient> = {},
): TmdbClient {
  const unused = (name: string) => async () => {
    throw new Error(`unexpected TMDB call: ${name}`)
  }
  return {
    search: unused('search'),
    getMovie: unused('getMovie'),
    getSeries: unused('getSeries'),
    getMovieTitleDetails: unused('getMovieTitleDetails'),
    getSeriesTitleDetails: unused('getSeriesTitleDetails'),
    getMovieNames: unused('getMovieNames'),
    getSeriesNames: unused('getSeriesNames'),
    getSeason: unused('getSeason'),
    getMovieImdbId: unused('getMovieImdbId'),
    getSeriesImdbId: unused('getSeriesImdbId'),
    getMovieOriginalLanguage: unused('getMovieOriginalLanguage'),
    getSeriesOriginalLanguage: unused('getSeriesOriginalLanguage'),
    ...overrides,
  }
}
