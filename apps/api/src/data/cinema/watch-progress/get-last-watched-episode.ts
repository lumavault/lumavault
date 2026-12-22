import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { and, desc, eq } from 'drizzle-orm'

/**
 * The episode of a series, by TMDB ID, that the viewer watched most recently, files or not. Null
 * when they have no progress on it.
 */
export async function getLastWatchedEpisode(
  db: DbOrTx,
  userId: string,
  tmdbSeriesId: number,
): Promise<{ seasonNumber: number; episodeNumber: number } | null> {
  const [row] = await db
    .select({
      seasonNumber: cinemaEpisodes.seasonNumber,
      episodeNumber: cinemaEpisodes.episodeNumber,
    })
    .from(cinemaWatchProgress)
    .innerJoin(
      cinemaEpisodes,
      eq(cinemaEpisodes.id, cinemaWatchProgress.episodeId),
    )
    .innerJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(
      and(
        eq(cinemaWatchProgress.userId, userId),
        eq(cinemaSeries.tmdbId, tmdbSeriesId),
      ),
    )
    .orderBy(desc(cinemaWatchProgress.updatedAt))
    .limit(1)
  return row ?? null
}
