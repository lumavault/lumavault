import type { DbOrTx } from '#/db/index.js'
import { cinemaUpcomingSeries } from '#/db/schemas/cinema/upcoming.js'

import type { UpcomingSeriesRow, UpcomingSeriesSave } from './types.js'

/**
 * Saves a series and its episodes, replacing any saved ones. The first save also records its
 * seasons as the baseline; later saves keep that baseline.
 */
export async function upsertUpcomingSeries(
  db: DbOrTx,
  series: UpcomingSeriesSave,
): Promise<UpcomingSeriesRow> {
  const { seasons, ...fields } = series
  const [row] = await db
    .insert(cinemaUpcomingSeries)
    .values({ ...fields, baselineSeasons: seasons })
    .onConflictDoUpdate({
      target: cinemaUpcomingSeries.tmdbId,
      set: { ...fields, updatedAt: new Date() },
    })
    .returning()
  return row!
}
