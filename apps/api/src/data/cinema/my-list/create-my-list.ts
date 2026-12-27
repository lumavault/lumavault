import type { DbOrTx } from '#/db/index.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'

import type { MyListTitle } from './types.js'

/**
 * Saves a title to the user's My List. Saving one already there changes nothing, so parallel
 * adds give one row. True when this call added the row.
 */
export async function addToMyList(
  db: DbOrTx,
  userId: string,
  title: MyListTitle,
): Promise<boolean> {
  const added = await db
    .insert(cinemaMyList)
    .values({ userId, kind: title.kind, tmdbId: title.tmdbId })
    .onConflictDoNothing()
    .returning({ id: cinemaMyList.id })
  return added.length > 0
}
