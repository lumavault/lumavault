import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { eq, type SQL } from 'drizzle-orm'

import { getMovieQuery, toCatalogMovie } from './get-movie-query.js'
import type { CatalogMovie } from './types.js'

async function getLibraryMovie(
  db: DbOrTx,
  where: SQL,
  userId: string,
): Promise<CatalogMovie | null> {
  const { query } = getMovieQuery(db, userId)
  const [row] = await query.where(where).limit(1).catch(noRowsOnBadUuid)
  return row ? toCatalogMovie(row) : null
}

/** One movie once in the library, with the caller's progress, or null when missing. addedAt is null when its file was removed. */
export async function getLibraryMovieById(
  db: DbOrTx,
  movieId: string,
  userId: string,
): Promise<CatalogMovie | null> {
  return getLibraryMovie(db, eq(cinemaMovies.id, uuid(movieId)), userId)
}

/** The same read as getLibraryMovieById, by the movie's TMDB ID. */
export async function getLibraryMovieByTmdbId(
  db: DbOrTx,
  tmdbId: number,
  userId: string,
): Promise<CatalogMovie | null> {
  return getLibraryMovie(db, eq(cinemaMovies.tmdbId, tmdbId), userId)
}
