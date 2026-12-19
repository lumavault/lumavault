import type { DbOrTx } from '#/db/index.js'
import { cinemaGenres } from '#/db/schemas/cinema/discovery.js'
import type { TmdbGenre } from '#/lib/tmdb/index.js'

import { getGenreIdsByTmdbIds } from './get-genre.js'

/**
 * Stores each TMDB genre not seen before and returns the stored genre ID for each TMDB genre
 * ID. Genres with a blank name are skipped.
 */
export async function createGenres(
  db: DbOrTx,
  genres: TmdbGenre[],
): Promise<Map<number, string>> {
  const values = genres
    .map((g) => ({ tmdbId: g.tmdbId, name: g.name.trim() }))
    .filter((g) => g.name)
    .sort((a, b) => a.tmdbId - b.tmdbId)
  if (values.length === 0) {
    return new Map()
  }
  // Do nothing takes no lock on existing genres, and sorting keeps new ones in one lock order.
  await db.insert(cinemaGenres).values(values).onConflictDoNothing()
  return getGenreIdsByTmdbIds(
    db,
    values.map((g) => g.tmdbId),
  )
}
