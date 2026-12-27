import { big } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { and, desc, eq, gt, or } from 'drizzle-orm'

/**
 * The episode of a series, by TMDB ID, that the viewer watched most recently, files or not. An
 * episode marked unwatched does not count. Null when they have watched none.
 */
export async function getLastWatchedEpisode(
  db: DbOrTx,
  userId: string,
  tmdbSeriesId: number,
): Promise<{
  seasonNumber: number
  episodeNumber: number
  finished: boolean
} | null> {
  const [row] = await db
    .select({
      seasonNumber: cinemaEpisodes.seasonNumber,
      episodeNumber: cinemaEpisodes.episodeNumber,
      finished: cinemaWatchProgress.finished,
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
        or(
          eq(cinemaWatchProgress.finished, true),
          gt(cinemaWatchProgress.positionMs, big(0n)),
        ),
      ),
    )
    .orderBy(desc(cinemaWatchProgress.updatedAt))
    .limit(1)
  return row ?? null
}
