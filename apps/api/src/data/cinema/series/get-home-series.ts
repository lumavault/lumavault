import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import { desc, eq, inArray, sql } from 'drizzle-orm'

import { getSeriesQuery, toPlayableSeries } from './get-series-query.js'
import type { PlayableSeriesSummary } from './types.js'

/** Playable series ordered by most recently added episode media file first. */
export async function getRecentlyAddedSeries(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<PlayableSeriesSummary[]> {
  const { query, stats } = getSeriesQuery(db, options.userId, true)
  const rows = await query
    .orderBy(desc(stats.addedAt), desc(cinemaSeries.id))
    .limit(options.limit)
  return toPlayableSeries(rows)
}

/**
 * Playable series in any of these genres, one row per series and genre. Each genre's newest
 * limitPerGenre series come first, so cutting per genre afterwards keeps them all.
 */
export async function getGenreSeries(
  db: DbOrTx,
  options: { userId: string; genreIds: string[]; limitPerGenre: number },
): Promise<{ genreId: string; series: PlayableSeriesSummary }[]> {
  if (options.genreIds.length === 0) {
    return []
  }
  const { query, stats } = getSeriesQuery(db, options.userId, true, {
    genreId: cinemaTitleGenres.genreId,
  })
  const rows = await query
    .innerJoin(
      cinemaTitleGenres,
      eq(cinemaTitleGenres.seriesId, cinemaSeries.id),
    )
    .where(inArray(cinemaTitleGenres.genreId, options.genreIds))
    .orderBy(
      sql`row_number() over (partition by ${cinemaTitleGenres.genreId} order by ${stats.addedAt} desc, ${cinemaSeries.id} desc)`,
    )
    .limit(options.genreIds.length * options.limitPerGenre)
  return rows.flatMap((row) =>
    toPlayableSeries([row]).map((series) => ({ genreId: row.genreId, series })),
  )
}
