import {
  keysetBeforeTz,
  keysetOrderDesc,
  likeContains,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaEvictions } from '#/db/schemas/cinema/storage.js'
import { and, eq, ilike } from 'drizzle-orm'

import type { EvictionListItem } from './types.js'

/** One page of evictions, newest first, with the TMDB IDs of titles still in the catalog. */
export async function getEvictionPage(
  db: DbOrTx,
  page: { query?: string; after?: PageCursor; limit: number },
): Promise<EvictionListItem[]> {
  const t = cinemaEvictions
  return db
    .select({
      eviction: t,
      movie: { tmdbId: cinemaMovies.tmdbId },
      episode: {
        seasonNumber: cinemaEpisodes.seasonNumber,
        episodeNumber: cinemaEpisodes.episodeNumber,
      },
      series: { tmdbId: cinemaSeries.tmdbId },
    })
    .from(t)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, t.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, t.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(
      and(
        page.query
          ? ilike(t.displayTitle, likeContains(page.query))
          : undefined,
        page.after ? keysetBeforeTz(t.evictedAt, t.id, page.after) : undefined,
      ),
    )
    .orderBy(...keysetOrderDesc(t.evictedAt, t.id))
    .limit(page.limit)
    .catch(noRowsOnBadUuid)
}
