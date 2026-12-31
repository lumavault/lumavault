import type { DbOrTx } from '#/db/index.js'
import { cinemaNewSeasonQueue } from '#/db/schemas/cinema/auto-queue.js'

import type { NewSeasonEpisode } from './types.js'

/** Records episodes the new-season rule queued for a viewer. Ones already recorded stay. */
export async function createNewSeasonQueue(
  db: DbOrTx,
  userId: string,
  tmdbSeriesId: number,
  episodes: NewSeasonEpisode[],
): Promise<void> {
  if (episodes.length === 0) {
    return
  }
  await db
    .insert(cinemaNewSeasonQueue)
    .values(
      episodes.map(({ seasonNumber, episodeNumber }) => ({
        userId,
        tmdbSeriesId,
        seasonNumber,
        episodeNumber,
      })),
    )
    .onConflictDoNothing()
}
