import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { getPlayableSeriesIdsByTmdbIds } from '#/data/cinema/series/get-series.js'
import type { DbOrTx } from '#/db/index.js'
import type { TmdbSearchResult } from '#/lib/tmdb/index.js'

/** Library IDs of search hits that are playable in the library, keyed by kind and TMDB ID. */
export async function libraryIdsFor(
  db: DbOrTx,
  results: TmdbSearchResult[],
): Promise<(result: TmdbSearchResult) => string | undefined> {
  const tmdbIdsOf = (kind: TmdbSearchResult['kind']) =>
    results.filter((r) => r.kind === kind).map((r) => r.tmdbId)
  const [movies, series] = await Promise.all([
    getPlayableMovieIdsByTmdbIds(db, tmdbIdsOf('movie')),
    getPlayableSeriesIdsByTmdbIds(db, tmdbIdsOf('series')),
  ])
  return (r) => (r.kind === 'movie' ? movies : series).get(r.tmdbId)
}
