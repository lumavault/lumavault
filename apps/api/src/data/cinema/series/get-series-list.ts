import {
  keysetAfterTz,
  keysetOrder,
  likeContains,
  type PageCursor,
} from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { and, ilike } from 'drizzle-orm'

import { getSeriesQuery, toPlayableSeries } from './get-series-query.js'
import type { PlayableSeriesSummary } from './types.js'

/** A cursor-paged slice of playable series ordered by creation time and ID, with optional title search. */
export async function getPlayableSeriesPage(
  db: DbOrTx,
  options: {
    userId: string
    query?: string
    after?: PageCursor
    limit: number
  },
): Promise<PlayableSeriesSummary[]> {
  const { query } = getSeriesQuery(db, options.userId, true)
  const pattern = options.query ? likeContains(options.query) : undefined
  const rows = await query
    .where(
      and(
        pattern ? ilike(cinemaSeries.title, pattern) : undefined,
        options.after
          ? keysetAfterTz(
              cinemaSeries.createdAt,
              cinemaSeries.id,
              options.after,
            )
          : undefined,
      ),
    )
    .orderBy(...keysetOrder(cinemaSeries.createdAt, cinemaSeries.id))
    .limit(options.limit)
  return toPlayableSeries(rows)
}
