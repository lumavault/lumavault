import type { DbOrTx } from '#/db/index.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'

import type { MyListTitle } from './types.js'

/**
 * Saves a title to the user's My List. Saving one already there changes nothing, so parallel
 * adds give one row.
 */
export async function addToMyList(
  db: DbOrTx,
  userId: string,
  title: MyListTitle,
): Promise<void> {
  await db
    .insert(cinemaMyList)
    .values({ userId, kind: title.kind, tmdbId: title.tmdbId })
    .onConflictDoNothing()
}
