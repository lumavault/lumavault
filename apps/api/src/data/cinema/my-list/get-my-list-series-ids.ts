import type { DbOrTx } from '#/db/index.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import { eq } from 'drizzle-orm'

/** TMDB IDs of every series on any viewer's My List, in the library or not, each once. */
export async function getMyListSeriesTmdbIds(db: DbOrTx): Promise<number[]> {
  const rows = await db
    .selectDistinct({ tmdbId: cinemaMyList.tmdbId })
    .from(cinemaMyList)
    .where(eq(cinemaMyList.kind, 'series'))
  return rows.map((row) => row.tmdbId)
}
