import type { DbOrTx } from '#/db/index.js'
import { cinemaGenres } from '#/db/schemas/cinema/discovery.js'
import type { TmdbGenre } from '#/lib/tmdb/index.js'
import { sql } from 'drizzle-orm'

/**
 * Inserts each TMDB genre or refreshes its name, and returns the stored genre ID for each
 * TMDB genre ID.
 */
export async function createGenres(
  db: DbOrTx,
  genres: TmdbGenre[],
): Promise<Map<number, string>> {
  if (genres.length === 0) {
    return new Map()
  }
  const rows = await db
    .insert(cinemaGenres)
    .values(genres.map((g) => ({ tmdbId: g.tmdbId, name: g.name })))
    .onConflictDoUpdate({
      target: cinemaGenres.tmdbId,
      set: { name: sql`excluded.name` },
    })
    .returning({ id: cinemaGenres.id, tmdbId: cinemaGenres.tmdbId })
  return new Map(rows.map((r) => [r.tmdbId, r.id]))
}
