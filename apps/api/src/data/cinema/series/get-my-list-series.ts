import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { inArray } from 'drizzle-orm'

import { getSeriesQuery, toCatalogSeriesSummary } from './get-series-query.js'
import type { CatalogSeriesSummary } from './types.js'

/**
 * Catalog series by ID for My List cards, available while any episode has a file. Counts cover
 * every episode once in the library. Missing IDs are left out.
 */
export async function getMyListSeries(
  db: DbOrTx,
  ids: string[],
  userId: string,
): Promise<CatalogSeriesSummary[]> {
  if (ids.length === 0) {
    return []
  }
  const { query } = getSeriesQuery(db, userId, false)
  const rows = await query.where(inArray(cinemaSeries.id, ids))
  return rows.map(toCatalogSeriesSummary)
}
