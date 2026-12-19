import type { DbOrTx } from '#/db/index.js'
import { cinemaGenres } from '#/db/schemas/cinema/discovery.js'
import { inArray } from 'drizzle-orm'

/** The stored genre ID for each of these TMDB genre IDs that has a stored genre. */
export async function getGenreIdsByTmdbIds(
  db: DbOrTx,
  tmdbIds: number[],
): Promise<Map<number, string>> {
  if (tmdbIds.length === 0) {
    return new Map()
  }
  const rows = await db
    .select({ id: cinemaGenres.id, tmdbId: cinemaGenres.tmdbId })
    .from(cinemaGenres)
    .where(inArray(cinemaGenres.tmdbId, tmdbIds))
  return new Map(rows.map((r) => [r.tmdbId, r.id]))
}
