import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { desc } from 'drizzle-orm'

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
