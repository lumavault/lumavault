import type { DbOrTx } from '#/db/index.js'
import { cinemaSkippedEpisodes } from '#/db/schemas/cinema/auto-queue.js'
import { and, eq, or } from 'drizzle-orm'

import { isSkipOf } from './get-skipped-episode.js'
import type { EpisodeTarget } from './types.js'

/** Deletes the viewer's own skips of the given episodes. Skips for every viewer stay. */
export async function deleteMySkippedEpisodes(
  db: DbOrTx,
  userId: string,
  episodes: EpisodeTarget[],
): Promise<void> {
  if (episodes.length === 0) {
    return
  }
  await db
    .delete(cinemaSkippedEpisodes)
    .where(
      and(
        eq(cinemaSkippedEpisodes.userId, userId),
        or(...episodes.map(isSkipOf)),
      ),
    )
}
