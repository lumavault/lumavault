import { keysetBeforeTz, keysetOrderDesc, type PageCursor } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies, cinemaSeries } from '#/db/schemas/cinema.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import { and, eq, isNotNull, or } from 'drizzle-orm'

import type { MyListEntry, MyListSave, MyListTitle } from './types.js'

/** Join condition matching a My List row to its library movie by kind and TMDB ID. */
export const myListMovieJoin = and(
  eq(cinemaMyList.kind, 'movie'),
  eq(cinemaMovies.tmdbId, cinemaMyList.tmdbId),
)

/** Join condition matching a My List row to its library series by kind and TMDB ID. */
export const myListSeriesJoin = and(
  eq(cinemaMyList.kind, 'series'),
  eq(cinemaSeries.tmdbId, cinemaMyList.tmdbId),
)

/** The kind and TMDB ID of a library movie or series, or null when no such title exists. */
export async function getMyListTitleByLibraryId(
  db: DbOrTx,
  kind: MyListTitle['kind'],
  id: string,
): Promise<MyListTitle | null> {
  const table = kind === 'movie' ? cinemaMovies : cinemaSeries
  const [row] = await db
    .select({ tmdbId: table.tmdbId })
    .from(table)
    .where(eq(table.id, id))
  return row ? { kind, tmdbId: row.tmdbId } : null
}

/** Every title on the user's My List with its library ID when it has one, in no particular order. */
export async function getMyListSaves(
  db: DbOrTx,
  userId: string,
): Promise<MyListSave[]> {
  const rows = await db
    .select({
      kind: cinemaMyList.kind,
      tmdbId: cinemaMyList.tmdbId,
      movieId: cinemaMovies.id,
      seriesId: cinemaSeries.id,
    })
    .from(cinemaMyList)
    .leftJoin(cinemaMovies, myListMovieJoin)
    .leftJoin(cinemaSeries, myListSeriesJoin)
    .where(eq(cinemaMyList.userId, userId))
  return rows.map((row) => ({
    kind: row.kind,
    tmdbId: row.tmdbId,
    libraryId: row.movieId ?? row.seriesId,
  }))
}

/**
 * A cursor-paged slice of the user's My List saves of library titles, newest save first, then row
 * ID descending. Saves with no library title are left out before paging, so pages stay full.
 */
export async function getMyListPage(
  db: DbOrTx,
  options: { userId: string; after?: PageCursor; limit: number },
): Promise<MyListEntry[]> {
  const rows = await db
    .select({
      id: cinemaMyList.id,
      addedAt: cinemaMyList.addedAt,
      kind: cinemaMyList.kind,
      tmdbId: cinemaMyList.tmdbId,
    })
    .from(cinemaMyList)
    .leftJoin(cinemaMovies, myListMovieJoin)
    .leftJoin(cinemaSeries, myListSeriesJoin)
    .where(
      and(
        eq(cinemaMyList.userId, options.userId),
        or(isNotNull(cinemaMovies.id), isNotNull(cinemaSeries.id)),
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
    title: { kind: row.kind, tmdbId: row.tmdbId },
  }))
}
