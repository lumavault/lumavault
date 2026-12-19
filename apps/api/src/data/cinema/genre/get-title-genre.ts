import { belongsToTitle, type TitleRef } from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaGenres,
  cinemaTitleGenres,
} from '#/db/schemas/cinema/discovery.js'
import { asc, eq } from 'drizzle-orm'

import type { GenreRow } from './types.js'

/** A title's genres, sorted by name. */
export async function getTitleGenres(
  db: DbOrTx,
  title: TitleRef,
): Promise<Pick<GenreRow, 'id' | 'name'>[]> {
  return db
    .select({ id: cinemaGenres.id, name: cinemaGenres.name })
    .from(cinemaTitleGenres)
    .innerJoin(cinemaGenres, eq(cinemaGenres.id, cinemaTitleGenres.genreId))
    .where(belongsToTitle(cinemaTitleGenres, title))
    .orderBy(asc(cinemaGenres.name), asc(cinemaGenres.id))
}
