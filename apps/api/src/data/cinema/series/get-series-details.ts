import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { and, asc, desc, isNotNull, isNull, lte } from 'drizzle-orm'

import type { SeriesDetailsTarget } from './types.js'

const targetColumns = {
  id: cinemaSeries.id,
  tmdbId: cinemaSeries.tmdbId,
  originalLanguage: cinemaSeries.originalLanguage,
  createdAt: cinemaSeries.createdAt,
  detailsFailures: cinemaSeries.detailsFailures,
  detailsNextFetchAt: cinemaSeries.detailsNextFetchAt,
}

/**
 * Series whose details are due, up to limit: never-fetched ones first, newest first, so a
 * series added during a backfill does not wait behind it; then ones past their next fetch
 * time, earliest first.
 */
export async function getSeriesDueForDetails(
  db: DbOrTx,
  options: { now: Date; limit: number },
): Promise<SeriesDetailsTarget[]> {
  const neverFetched = await db
    .select(targetColumns)
    .from(cinemaSeries)
    .where(isNull(cinemaSeries.detailsNextFetchAt))
    .orderBy(desc(cinemaSeries.createdAt), desc(cinemaSeries.id))
    .limit(options.limit)
  const remaining = options.limit - neverFetched.length
  if (remaining <= 0) {
    return neverFetched
  }
  const pastDue = await db
    .select(targetColumns)
    .from(cinemaSeries)
    .where(
      and(
        isNotNull(cinemaSeries.detailsNextFetchAt),
        lte(cinemaSeries.detailsNextFetchAt, options.now),
      ),
    )
    .orderBy(asc(cinemaSeries.detailsNextFetchAt))
    .limit(remaining)
  return [...neverFetched, ...pastDue]
}
