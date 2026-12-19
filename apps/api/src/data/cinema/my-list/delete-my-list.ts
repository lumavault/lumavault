import type { DbOrTx } from '#/db/index.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import { and, eq } from 'drizzle-orm'

import { titleColumn } from './get-my-list.js'
import type { MyListTitle } from './types.js'

/** Removes a title from the user's My List. Removing one that is not there changes nothing. */
export async function removeFromMyList(
  db: DbOrTx,
  userId: string,
  title: MyListTitle,
): Promise<void> {
  await db
    .delete(cinemaMyList)
    .where(
      and(eq(cinemaMyList.userId, userId), eq(titleColumn(title), title.id)),
    )
}
