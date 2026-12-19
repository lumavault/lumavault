import type { DbOrTx } from '#/db/index.js'
import { cinemaGenres } from '#/db/schemas/cinema/discovery.js'
import { inArray } from 'drizzle-orm'

import type { GenreRow } from './types.js'

/** Stored genres among these TMDB genre IDs. */
export async function getGenresByTmdbIds(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<Pick<GenreRow, 'id' | 'tmdbId'>[]> {
  if (tmdbIds.length === 0) {
    return []
  }
  return db
    .select({ id: cinemaGenres.id, tmdbId: cinemaGenres.tmdbId })
    .from(cinemaGenres)
    .where(inArray(cinemaGenres.tmdbId, tmdbIds))
}
