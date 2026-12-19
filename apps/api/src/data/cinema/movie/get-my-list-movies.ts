import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { inArray } from 'drizzle-orm'

import { getMovieQuery, toCatalogMovie } from './get-movie-query.js'
import type { CatalogMovie } from './types.js'

/** Catalog movies by ID for My List cards, with or without a file. Missing IDs are left out. */
export async function getMyListMovies(
  db: DbOrTx,
  ids: string[],
  userId: string,
): Promise<CatalogMovie[]> {
  if (ids.length === 0) {
    return []
  }
  const { query } = getMovieQuery(db, userId)
  const rows = await query.where(inArray(cinemaMovies.id, ids))
  return rows.map(toCatalogMovie)
}
