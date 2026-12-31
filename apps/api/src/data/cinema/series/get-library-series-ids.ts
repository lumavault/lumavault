import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'

/** TMDB IDs of every library series, fully evicted ones included. */
export async function getLibrarySeriesTmdbIds(db: DbOrTx): Promise<number[]> {
  const rows = await db
    .select({ tmdbId: cinemaSeries.tmdbId })
    .from(cinemaSeries)
  return rows.map((row) => row.tmdbId)
}
