import { big } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies, cinemaWatchProgress } from '#/db/schemas/cinema.js'
import { and, desc, eq, gt } from 'drizzle-orm'

import {
  getMovieQuery,
  toCatalogMovie,
  toPlayableMovies,
} from './get-movie-query.js'
import type { ContinueWatchingMovie, PlayableMovie } from './types.js'

/** Playable movies ordered by most recently added media file first. */
export async function getRecentlyAddedMovies(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<PlayableMovie[]> {
  const { query, movieFiles, hasFile } = getMovieQuery(db, options.userId)
  const rows = await query
    .where(hasFile)
    .orderBy(desc(movieFiles.addedAt), desc(cinemaMovies.id))
    .limit(options.limit)
  return toPlayableMovies(rows)
}

/**
 * Movies the caller started and has not finished, ordered by latest progress update. Movies
 * whose file was removed stay listed, with addedAt null.
 */
export async function getContinueWatchingMovies(
  db: DbOrTx,
  options: { userId: string; limit: number },
): Promise<ContinueWatchingMovie[]> {
  const { query } = getMovieQuery(db, options.userId)
  const rows = await query
    .where(
      and(
        eq(cinemaWatchProgress.userId, options.userId),
        eq(cinemaWatchProgress.finished, false),
        gt(cinemaWatchProgress.positionMs, big(0n)),
      ),
    )
    .orderBy(desc(cinemaWatchProgress.updatedAt), desc(cinemaMovies.id))
    .limit(options.limit)

  return rows.flatMap((row) => {
    const movie = toCatalogMovie(row)
    return movie.progress ? [{ movie, progress: movie.progress }] : []
  })
}
