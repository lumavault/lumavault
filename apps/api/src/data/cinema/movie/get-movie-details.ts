import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { and, asc, desc, isNotNull, isNull, lte } from 'drizzle-orm'

import type { MovieDetailsTarget } from './types.js'

const targetColumns = {
  id: cinemaMovies.id,
  tmdbId: cinemaMovies.tmdbId,
  originalLanguage: cinemaMovies.originalLanguage,
  createdAt: cinemaMovies.createdAt,
  detailsFailures: cinemaMovies.detailsFailures,
  detailsNextFetchAt: cinemaMovies.detailsNextFetchAt,
}

/**
 * Movies whose details are due, up to limit: never-fetched ones first, newest first, so a
 * movie added during a backfill does not wait behind it; then ones past their next fetch
 * time, earliest first.
 */
export async function getMoviesDueForDetails(
  db: DbOrTx,
  options: { now: Date; limit: number },
): Promise<MovieDetailsTarget[]> {
  const neverFetched = await db
    .select(targetColumns)
    .from(cinemaMovies)
    .where(isNull(cinemaMovies.detailsNextFetchAt))
    .orderBy(desc(cinemaMovies.createdAt), desc(cinemaMovies.id))
    .limit(options.limit)
  const remaining = options.limit - neverFetched.length
  if (remaining <= 0) {
    return neverFetched
  }
  const pastDue = await db
    .select(targetColumns)
    .from(cinemaMovies)
    .where(
      and(
        isNotNull(cinemaMovies.detailsNextFetchAt),
        lte(cinemaMovies.detailsNextFetchAt, options.now),
      ),
    )
    .orderBy(asc(cinemaMovies.detailsNextFetchAt))
    .limit(remaining)
  return [...neverFetched, ...pastDue]
}
