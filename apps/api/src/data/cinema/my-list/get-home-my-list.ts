import {
  getMovieQuery,
  toPlayableMovies,
} from '#/data/cinema/movie/get-movie-query.js'
import type { PlayableMovie } from '#/data/cinema/movie/types.js'
import {
  getSeriesQuery,
  toPlayableSeries,
} from '#/data/cinema/series/get-series-query.js'
import type { PlayableSeriesSummary } from '#/data/cinema/series/types.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies, cinemaSeries } from '#/db/schemas/cinema.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import { and, desc, eq } from 'drizzle-orm'

import { myListMovieJoin, myListSeriesJoin } from './get-my-list.js'

/** A saved title's card with the time the viewer saved it. */
export interface HomeMyListItem<T> {
  savedAt: Date
  title: T
}

// Pairs each row's card, when playable, with its save time.
function withSavedAt<R extends { savedAt: Date }, T>(
  rows: R[],
  toPlayable: (rows: R[]) => T[],
): HomeMyListItem<T>[] {
  return rows.flatMap((row) =>
    toPlayable([row]).map((title) => ({ savedAt: row.savedAt, title })),
  )
}

/** The viewer's saved movies that have a playable file, newest saved first. */
export async function getHomeMyListMovies(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<HomeMyListItem<PlayableMovie>[]> {
  const { query, hasFile } = getMovieQuery(db, options.userId, {
    savedAt: cinemaMyList.addedAt,
  })
  const rows = await query
    .innerJoin(cinemaMyList, myListMovieJoin)
    .where(and(eq(cinemaMyList.userId, options.userId), hasFile))
    .orderBy(desc(cinemaMyList.addedAt), desc(cinemaMovies.id))
    .limit(options.limit)
  return withSavedAt(rows, toPlayableMovies)
}

/** The viewer's saved series that have a playable episode, newest saved first. */
export async function getHomeMyListSeries(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<HomeMyListItem<PlayableSeriesSummary>[]> {
  const { query } = getSeriesQuery(db, options.userId, true, {
    savedAt: cinemaMyList.addedAt,
  })
  const rows = await query
    .innerJoin(cinemaMyList, myListSeriesJoin)
    .where(eq(cinemaMyList.userId, options.userId))
    .orderBy(desc(cinemaMyList.addedAt), desc(cinemaSeries.id))
    .limit(options.limit)
  return withSavedAt(rows, toPlayableSeries)
}
