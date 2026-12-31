import type { DbOrTx } from '#/db/index.js'
import { cinemaSkippedEpisodes } from '#/db/schemas/cinema/auto-queue.js'

import type { EpisodeTarget } from './types.js'

/**
 * Stops auto-queue from queueing an episode for one viewer, or for every viewer when userId is
 * null. Does nothing when that skip is already saved.
 */
export async function createSkippedEpisode(
  db: DbOrTx,
  userId: string | null,
  episode: EpisodeTarget,
): Promise<void> {
  await db
    .insert(cinemaSkippedEpisodes)
    .values({
      userId,
      tmdbSeriesId: episode.tmdbSeriesId,
      seasonNumber: episode.seasonNumber,
      episodeNumber: episode.episodeNumber,
    })
    .onConflictDoNothing()
}
