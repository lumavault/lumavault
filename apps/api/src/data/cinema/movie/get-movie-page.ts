import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { eq } from 'drizzle-orm'

import { selectMovies, toCatalogMovie } from './select-movie.js'
import type { CatalogMovie } from './types.js'

/** One movie once in the library, with the caller's progress, or null when missing. addedAt is null when its file was removed. */
export async function getLibraryMovieById(
  db: DbOrTx,
  movieId: string,
  userId: string,
): Promise<CatalogMovie | null> {
  const { query } = selectMovies(db, userId)
  const [row] = await query
    .where(eq(cinemaMovies.id, uuid(movieId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ? toCatalogMovie(row) : null
}
