import {
  keysetBeforeTz,
  keysetOrderDesc,
  likeContains,
  type PageCursor,
} from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import { and, eq, ilike, inArray } from 'drizzle-orm'

import { getSeriesQuery, toPlayableSeries } from './get-series-query.js'
import type { PlayableSeriesSummary } from './types.js'

/**
 * A cursor-paged slice of playable series, newest episode media file first, with optional title
 * search and genre filter. The cursor's createdAt is the series' latest file time.
 */
export async function getRecentlyAddedSeriesPage(
  db: DbOrTx,
  options: {
    userId: string
    query?: string
    genreId?: string
    after?: PageCursor
    limit: number
  },
): Promise<PlayableSeriesSummary[]> {
  const { query, stats } = getSeriesQuery(db, options.userId, true)
  const pattern = options.query ? likeContains(options.query) : undefined
  const rows = await query
    .where(
      and(
        pattern ? ilike(cinemaSeries.title, pattern) : undefined,
        options.genreId
          ? inArray(
              cinemaSeries.id,
              db
                .select({ id: cinemaTitleGenres.seriesId })
                .from(cinemaTitleGenres)
                .where(eq(cinemaTitleGenres.genreId, options.genreId)),
            )
          : undefined,
        options.after
          ? keysetBeforeTz(stats.addedAt, cinemaSeries.id, options.after)
          : undefined,
      ),
    )
    .orderBy(...keysetOrderDesc(stats.addedAt, cinemaSeries.id))
    .limit(options.limit)
  return toPlayableSeries(rows)
}
