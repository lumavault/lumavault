import {
  belongsToTitle,
  titleOwner,
  type TitleRef,
} from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSimilarTitles } from '#/db/schemas/cinema/discovery.js'
import type { TmdbSimilarTitle } from '#/lib/tmdb/index.js'

/** Replaces a title's similar titles; list order is the stored position. */
export async function updateSimilarTitles(
  db: DbOrTx,
  title: TitleRef,
  similar: TmdbSimilarTitle[],
): Promise<void> {
  await db
    .delete(cinemaSimilarTitles)
    .where(belongsToTitle(cinemaSimilarTitles, title))
  if (similar.length === 0) {
    return
  }
  const owner = titleOwner(title)
  await db.insert(cinemaSimilarTitles).values(
    similar.map((s, position) => ({
      ...owner,
      position,
      kind: s.kind,
      tmdbId: s.tmdbId,
      title: s.title,
      year: s.releaseYear,
      overview: s.overview,
      posterPath: s.posterPath,
      backdropPath: s.backdropPath,
    })),
  )
}
