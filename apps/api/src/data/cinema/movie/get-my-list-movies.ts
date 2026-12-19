import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { inArray } from 'drizzle-orm'

import { getMovieQuery, toCatalogMovie } from './get-movie-query.js'
import type { CatalogMovie } from './types.js'

/**
 * Catalog movies by TMDB ID for My List cards, with or without a file. TMDB IDs with no library
 * movie are left out.
 */
export async function getMyListMovies(
  db: DbOrTx,
  tmdbIds: number[],
  userId: string,
): Promise<CatalogMovie[]> {
  if (tmdbIds.length === 0) {
    return []
  }
  const { query } = getMovieQuery(db, userId)
  const rows = await query.where(inArray(cinemaMovies.tmdbId, tmdbIds))
  return rows.map(toCatalogMovie)
}
