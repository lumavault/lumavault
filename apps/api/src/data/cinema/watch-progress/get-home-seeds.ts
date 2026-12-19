import type { TitleRef } from '#/data/cinema/title.js'
import { big } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { and, desc, eq, gt, gte, max, or } from 'drizzle-orm'

/** A title the viewer watched, with its display title. */
export interface HomeSeed {
  title: TitleRef
  name: string
}

/**
 * The viewer's most recently watched movies and series, files or not. A row counts once it was
 * finished at least once or played to watchedPositionMs; a series counts through any episode,
 * and its recency is the latest update among its counted rows.
 */
export async function getHomeSeeds(
  db: DbOrTx,
  options: { userId: string; watchedPositionMs: bigint; limit: number },
): Promise<HomeSeed[]> {
  const watchedAt = max(cinemaWatchProgress.updatedAt)
  const rows = await db
    .select({
      movie: { id: cinemaMovies.id, title: cinemaMovies.title },
      series: { id: cinemaSeries.id, title: cinemaSeries.title },
      watchedAt,
    })
    .from(cinemaWatchProgress)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, cinemaWatchProgress.movieId))
    .leftJoin(
      cinemaEpisodes,
      eq(cinemaEpisodes.id, cinemaWatchProgress.episodeId),
    )
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(
      and(
        eq(cinemaWatchProgress.userId, options.userId),
        or(
          gt(cinemaWatchProgress.watchCount, 0),
          eq(cinemaWatchProgress.finished, true),
          gte(cinemaWatchProgress.positionMs, big(options.watchedPositionMs)),
        ),
      ),
    )
    .groupBy(cinemaMovies.id, cinemaSeries.id)
    .orderBy(desc(watchedAt), desc(cinemaMovies.id), desc(cinemaSeries.id))
    .limit(options.limit)
  return rows.flatMap((row): HomeSeed[] => {
    if (row.movie) {
      return [
        { title: { kind: 'movie', id: row.movie.id }, name: row.movie.title },
      ]
    }
    if (row.series) {
      return [
        {
          title: { kind: 'series', id: row.series.id },
          name: row.series.title,
        },
      ]
    }
    return []
  })
}
