import { big } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies, cinemaWatchProgress } from '#/db/schemas/cinema.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm'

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

/**
 * Playable movies in any of these genres, one row per movie and genre. Each genre's newest
 * limitPerGenre movies come first, so cutting per genre afterwards keeps them all.
 */
export async function getGenreMovies(
  db: DbOrTx,
  options: { userId: string; genreIds: string[]; limitPerGenre: number },
): Promise<{ genreId: string; movie: PlayableMovie }[]> {
  if (options.genreIds.length === 0) {
    return []
  }
  const { query, movieFiles, hasFile } = getMovieQuery(db, options.userId, {
    genreId: cinemaTitleGenres.genreId,
  })
  const rows = await query
    .innerJoin(
      cinemaTitleGenres,
      eq(cinemaTitleGenres.movieId, cinemaMovies.id),
    )
    .where(and(hasFile, inArray(cinemaTitleGenres.genreId, options.genreIds)))
    .orderBy(
      sql`row_number() over (partition by ${cinemaTitleGenres.genreId} order by ${movieFiles.addedAt} desc, ${cinemaMovies.id} desc)`,
    )
    .limit(options.genreIds.length * options.limitPerGenre)
  return rows.flatMap((row) =>
    toPlayableMovies([row]).map((movie) => ({ genreId: row.genreId, movie })),
  )
}
