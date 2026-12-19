import type { TitleRef } from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaMovies,
  cinemaSeries,
  type StoredTrailer,
} from '#/db/schemas/cinema.js'
import { eq } from 'drizzle-orm'

/** A title's stored trailers in display order, or none when the title is missing. */
export async function getTitleTrailers(
  db: DbOrTx,
  title: TitleRef,
): Promise<StoredTrailer[]> {
  const table = title.kind === 'movie' ? cinemaMovies : cinemaSeries
  const [row] = await db
    .select({ trailers: table.trailers })
    .from(table)
    .where(eq(table.id, title.id))
    .limit(1)
  return row?.trailers ?? []
}
