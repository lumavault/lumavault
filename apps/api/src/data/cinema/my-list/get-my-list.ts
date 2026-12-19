import { keysetBeforeTz, keysetOrderDesc, type PageCursor } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import { and, eq } from 'drizzle-orm'

import type { MyListEntry, MyListTitle } from './types.js'

/** The My List column that holds this kind of title. */
export function titleColumn(title: MyListTitle) {
  return title.kind === 'movie' ? cinemaMyList.movieId : cinemaMyList.seriesId
}

/** Movie and series columns for a row saving this title. */
export function titleColumns(title: MyListTitle) {
  return title.kind === 'movie'
    ? { movieId: title.id, seriesId: null }
    : { movieId: null, seriesId: title.id }
}

function toTitle(row: {
  movieId: string | null
  seriesId: string | null
}): MyListTitle {
  return row.movieId !== null
    ? { kind: 'movie', id: row.movieId }
    : { kind: 'series', id: row.seriesId! }
}

/** Every title on the user's My List, in no particular order. */
export async function getMyListTitles(
  db: DbOrTx,
  userId: string,
): Promise<MyListTitle[]> {
  const rows = await db
    .select({ movieId: cinemaMyList.movieId, seriesId: cinemaMyList.seriesId })
    .from(cinemaMyList)
    .where(eq(cinemaMyList.userId, userId))
  return rows.map(toTitle)
}

/** A cursor-paged slice of the user's My List, newest save first, then row ID descending. */
export async function getMyListPage(
  db: DbOrTx,
  options: { userId: string; after?: PageCursor; limit: number },
): Promise<MyListEntry[]> {
  const rows = await db
    .select({
      id: cinemaMyList.id,
      addedAt: cinemaMyList.addedAt,
      movieId: cinemaMyList.movieId,
      seriesId: cinemaMyList.seriesId,
    })
    .from(cinemaMyList)
    .where(
      and(
        eq(cinemaMyList.userId, options.userId),
        options.after
          ? keysetBeforeTz(cinemaMyList.addedAt, cinemaMyList.id, options.after)
          : undefined,
      ),
    )
    .orderBy(...keysetOrderDesc(cinemaMyList.addedAt, cinemaMyList.id))
    .limit(options.limit)
  return rows.map((row) => ({
    id: row.id,
    addedAt: row.addedAt,
    title: toTitle(row),
  }))
}
