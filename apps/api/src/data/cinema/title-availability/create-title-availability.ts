import type { DbOrTx } from '#/db/index.js'
import { cinemaTitleAvailability } from '#/db/schemas/cinema/title-availability.js'

import type { AvailabilityTitle } from './types.js'

/**
 * Records titles as unchecked and due now. A title already recorded keeps its answer and due
 * time.
 */
export async function recordUncheckedTitles(
  db: DbOrTx,
  titles: AvailabilityTitle[],
): Promise<void> {
  if (titles.length === 0) {
    return
  }
  await db
    .insert(cinemaTitleAvailability)
    .values(titles.map((t) => ({ kind: t.kind, tmdbId: t.tmdbId })))
    .onConflictDoNothing()
}
