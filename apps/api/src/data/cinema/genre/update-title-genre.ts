import {
  belongsToTitle,
  titleOwner,
  type TitleRef,
} from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaTitleGenres } from '#/db/schemas/cinema/discovery.js'
import type { TmdbGenre } from '#/lib/tmdb/index.js'

import { createGenres } from './create-genre.js'

/** Replaces a title's genres with these TMDB genres, storing any genre not seen before. */
export async function updateTitleGenres(
  db: DbOrTx,
  title: TitleRef,
  genres: TmdbGenre[],
): Promise<void> {
  const genreIds = await createGenres(db, genres)
  await db
    .delete(cinemaTitleGenres)
    .where(belongsToTitle(cinemaTitleGenres, title))
  if (genreIds.size === 0) {
    return
  }
  const owner = titleOwner(title)
  await db
    .insert(cinemaTitleGenres)
    .values([...genreIds.values()].map((genreId) => ({ ...owner, genreId })))
}
