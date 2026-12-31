import type { DbOrTx } from '#/db/index.js'
import { cinemaNewSeasonQueue } from '#/db/schemas/cinema/auto-queue.js'
import { and, asc, eq } from 'drizzle-orm'

import type { NewSeasonEpisode } from './types.js'

/** Every episode of a series the new-season rule has queued for a viewer, in episode order. */
export async function getNewSeasonQueue(
  db: DbOrTx,
  userId: string,
  tmdbSeriesId: number,
): Promise<NewSeasonEpisode[]> {
  const t = cinemaNewSeasonQueue
  return db
    .select({
      seasonNumber: t.seasonNumber,
      episodeNumber: t.episodeNumber,
    })
    .from(t)
    .where(and(eq(t.userId, userId), eq(t.tmdbSeriesId, tmdbSeriesId)))
    .orderBy(asc(t.seasonNumber), asc(t.episodeNumber))
}
