import { isForeignKeyViolation } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'

import { titleColumns } from './get-my-list.js'
import type { MyListTitle } from './types.js'

const TITLE_FK_CONSTRAINTS = new Set([
  'my_list_movie_id_movies_id_fk',
  'my_list_series_id_series_id_fk',
])

/**
 * Saves a title to the user's My List. Saving one already there changes nothing, so parallel
 * adds give one row. Returns false when the title is not in the catalog.
 */
export async function addToMyList(
  db: DbOrTx,
  userId: string,
  title: MyListTitle,
): Promise<boolean> {
  try {
    await db
      .insert(cinemaMyList)
      .values({ userId, ...titleColumns(title) })
      .onConflictDoNothing()
    return true
  } catch (err) {
    if (isForeignKeyViolation(err, TITLE_FK_CONSTRAINTS)) {
      return false
    }
    throw err
  }
}
