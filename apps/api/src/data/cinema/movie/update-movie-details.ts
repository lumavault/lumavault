import { DETAILS_REFRESH_AGE_MS } from '#/data/cinema/constants.js'
import { updateTitleCredits } from '#/data/cinema/credit/update-credit.js'
import { updateTitleGenres } from '#/data/cinema/genre/update-title-genre.js'
import { updateSimilarTitles } from '#/data/cinema/similar-title/update-similar-title.js'
import type { TitleRef } from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { nextTryAfterFailure } from '#/lib/retry.js'
import type { TmdbTitleDetails } from '#/lib/tmdb/index.js'
import { eq, sql } from 'drizzle-orm'

/**
 * Saves everything fetched for one movie in one transaction: its age rating, score and
 * trailers, and a full replacement of its genres, credits and similar titles. Records the
 * fetch as a success, so the next one is a refresh age away. Returns false when the movie
 * does not exist.
 */
export async function updateMovieDetails(
  db: DbOrTx,
  movieId: string,
  details: TmdbTitleDetails,
  now: Date,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(cinemaMovies)
      .set({
        ageRating: details.ageRating,
        tmdbScore: details.score,
        trailers: details.trailers.map((t) => ({
          youtubeKey: t.key,
          name: t.name,
        })),
        detailsFailures: 0,
        detailsNextFetchAt: new Date(now.getTime() + DETAILS_REFRESH_AGE_MS),
      })
      .where(eq(cinemaMovies.id, movieId))
      .returning({ id: cinemaMovies.id })
    if (!row) {
      return false
    }
    const title: TitleRef = { kind: 'movie', id: movieId }
    await updateTitleGenres(tx, title, details.genres)
    await updateTitleCredits(tx, title, details)
    await updateSimilarTitles(tx, title, details.similar)
    return true
  })
}

/**
 * Records a failed details fetch: one more failure in a row, and a next fetch that waits
 * longer after each one. Leaves the stored details and updatedAt alone.
 */
export async function updateMovieDetailsFailure(
  db: DbOrTx,
  movieId: string,
  now: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(cinemaMovies)
      .set({
        detailsFailures: sql`${cinemaMovies.detailsFailures} + 1`,
        updatedAt: sql`${cinemaMovies.updatedAt}`,
      })
      .where(eq(cinemaMovies.id, movieId))
      .returning({ failures: cinemaMovies.detailsFailures })
    if (!row) {
      return
    }
    await tx
      .update(cinemaMovies)
      .set({
        detailsNextFetchAt: nextTryAfterFailure(row.failures, now),
        updatedAt: sql`${cinemaMovies.updatedAt}`,
      })
      .where(eq(cinemaMovies.id, movieId))
  })
}
