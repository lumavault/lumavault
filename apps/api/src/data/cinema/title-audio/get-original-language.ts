import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies, cinemaSeries } from '#/db/schemas/cinema.js'
import { and, inArray, isNotNull } from 'drizzle-orm'

import { tmdbIdsByKind } from './audio-title.js'
import type { AudioTitle } from './types.js'

/**
 * The original languages stored for the given titles. Titles outside the library, and library
 * titles whose language is not known yet, are left out.
 */
export async function getStoredOriginalLanguages(
  db: DbOrTx,
  titles: readonly AudioTitle[],
): Promise<(AudioTitle & { language: string | null })[]> {
  const { movieIds, seriesIds } = tmdbIdsByKind(titles)
  const [movies, series] = await Promise.all([
    db
      .select({
        tmdbId: cinemaMovies.tmdbId,
        language: cinemaMovies.originalLanguage,
      })
      .from(cinemaMovies)
      .where(
        and(
          inArray(cinemaMovies.tmdbId, movieIds),
          isNotNull(cinemaMovies.originalLanguage),
        ),
      ),
    db
      .select({
        tmdbId: cinemaSeries.tmdbId,
        language: cinemaSeries.originalLanguage,
      })
      .from(cinemaSeries)
      .where(
        and(
          inArray(cinemaSeries.tmdbId, seriesIds),
          isNotNull(cinemaSeries.originalLanguage),
        ),
      ),
  ])
  return [
    ...movies.map((row) => ({ kind: 'movie' as const, ...row })),
    ...series.map((row) => ({ kind: 'series' as const, ...row })),
  ]
}
