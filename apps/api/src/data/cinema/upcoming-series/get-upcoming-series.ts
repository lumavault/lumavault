import type { DbOrTx } from '#/db/index.js'
import { cinemaUpcomingSeries } from '#/db/schemas/cinema/upcoming.js'
import { asc, lte } from 'drizzle-orm'

import type { UpcomingSeriesRow } from './types.js'

/** Series whose next read is due, oldest due first, up to limit. */
export async function getDueUpcomingSeries(
  db: DbOrTx,
  options: { now: Date; limit: number },
): Promise<UpcomingSeriesRow[]> {
  return db
    .select()
    .from(cinemaUpcomingSeries)
    .where(lte(cinemaUpcomingSeries.dueAt, options.now))
    .orderBy(asc(cinemaUpcomingSeries.dueAt), asc(cinemaUpcomingSeries.id))
    .limit(options.limit)
}

/** Every stored series, by title. */
export async function getAllUpcomingSeries(
  db: DbOrTx,
): Promise<UpcomingSeriesRow[]> {
  return db
    .select()
    .from(cinemaUpcomingSeries)
    .orderBy(asc(cinemaUpcomingSeries.title), asc(cinemaUpcomingSeries.id))
}
