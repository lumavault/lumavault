import type { DbOrTx } from '#/db/index.js'
import { cinemaUpcomingSeries } from '#/db/schemas/cinema/upcoming.js'
import { inArray } from 'drizzle-orm'

/** Deletes the stored series with these TMDB IDs and returns how many it deleted. */
export async function deleteUpcomingSeries(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<number> {
  if (tmdbIds.length === 0) {
    return 0
  }
  const rows = await db
    .delete(cinemaUpcomingSeries)
    .where(inArray(cinemaUpcomingSeries.tmdbId, tmdbIds))
    .returning({ id: cinemaUpcomingSeries.id })
  return rows.length
}
