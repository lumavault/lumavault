import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { getPlayableSeriesIdsByTmdbIds } from '#/data/cinema/series/get-series.js'
import { belongsToTitle, type TitleRef } from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSimilarTitles } from '#/db/schemas/cinema/discovery.js'
import { asc } from 'drizzle-orm'

import type { SimilarTitle } from './types.js'

/**
 * A title's similar titles in display order, each with its library ID when a title of the
 * same kind and TMDB ID has a playable file.
 */
export async function getSimilarTitles(
  db: DbOrTx,
  title: TitleRef,
): Promise<SimilarTitle[]> {
  const rows = await db
    .select({
      kind: cinemaSimilarTitles.kind,
      tmdbId: cinemaSimilarTitles.tmdbId,
      title: cinemaSimilarTitles.title,
      year: cinemaSimilarTitles.year,
      overview: cinemaSimilarTitles.overview,
      posterPath: cinemaSimilarTitles.posterPath,
      backdropPath: cinemaSimilarTitles.backdropPath,
    })
    .from(cinemaSimilarTitles)
    .where(belongsToTitle(cinemaSimilarTitles, title))
    .orderBy(asc(cinemaSimilarTitles.position))
  const tmdbIdsOf = (kind: SimilarTitle['kind']) =>
    rows.filter((r) => r.kind === kind).map((r) => r.tmdbId)
  const [movies, series] = await Promise.all([
    getPlayableMovieIdsByTmdbIds(db, tmdbIdsOf('movie')),
    getPlayableSeriesIdsByTmdbIds(db, tmdbIdsOf('series')),
  ])
  return rows.map((row) => ({
    ...row,
    libraryId: (row.kind === 'movie' ? movies : series).get(row.tmdbId) ?? null,
  }))
}
