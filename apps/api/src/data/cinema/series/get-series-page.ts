import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { eq } from 'drizzle-orm'

import { getSeriesQuery, toCatalogSeriesSummary } from './get-series-query.js'
import type { CatalogSeriesSummary } from './types.js'

/** One series once in the library, with caller counts over all its episodes, or null when missing. addedAt is null when no episode has a file. */
export async function getLibrarySeriesById(
  db: DbOrTx,
  seriesId: string,
  userId: string,
): Promise<CatalogSeriesSummary | null> {
  const { query } = getSeriesQuery(db, userId, false)
  const [row] = await query
    .where(eq(cinemaSeries.id, uuid(seriesId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ? toCatalogSeriesSummary(row) : null
}
