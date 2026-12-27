import type { TitleRef } from '#/data/cinema/title.js'
import { big } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaEpisodes, cinemaWatchProgress } from '#/db/schemas/cinema.js'
import { desc, eq, gt, gte, max, or } from 'drizzle-orm'

/**
 * The library titles any viewer watched most recently. A row counts once it was finished at
 * least once or played to watchedPositionMs; a series counts through any episode.
 */
export async function getRecentlyWatchedTitles(
  db: DbOrTx,
  options: { watchedPositionMs: bigint; limit: number },
): Promise<TitleRef[]> {
  const watchedAt = max(cinemaWatchProgress.updatedAt)
  const rows = await db
    .select({
      movieId: cinemaWatchProgress.movieId,
      seriesId: cinemaEpisodes.seriesId,
    })
    .from(cinemaWatchProgress)
    .leftJoin(
      cinemaEpisodes,
      eq(cinemaEpisodes.id, cinemaWatchProgress.episodeId),
    )
    .where(
      or(
        gt(cinemaWatchProgress.watchCount, 0),
        eq(cinemaWatchProgress.finished, true),
        gte(cinemaWatchProgress.positionMs, big(options.watchedPositionMs)),
      ),
    )
    .groupBy(cinemaWatchProgress.movieId, cinemaEpisodes.seriesId)
    .orderBy(
      desc(watchedAt),
      desc(cinemaWatchProgress.movieId),
      desc(cinemaEpisodes.seriesId),
    )
    .limit(options.limit)
  return rows.flatMap((row): TitleRef[] => {
    if (row.movieId) {
      return [{ kind: 'movie', id: row.movieId }]
    }
    if (row.seriesId) {
      return [{ kind: 'series', id: row.seriesId }]
    }
    return []
  })
}
