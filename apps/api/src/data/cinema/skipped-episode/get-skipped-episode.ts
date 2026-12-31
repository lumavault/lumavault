import type { DbOrTx } from '#/db/index.js'
import { cinemaSkippedEpisodes } from '#/db/schemas/cinema/auto-queue.js'
import { and, eq, isNull, or, type SQL } from 'drizzle-orm'

import type { EpisodeTarget } from './types.js'

/** Matches skips of one episode, whoever they are for. */
export function isSkipOf(episode: EpisodeTarget): SQL {
  const t = cinemaSkippedEpisodes
  return and(
    eq(t.tmdbSeriesId, episode.tmdbSeriesId),
    eq(t.seasonNumber, episode.seasonNumber),
    eq(t.episodeNumber, episode.episodeNumber),
  )!
}

/** Which of the given episodes are skipped for the viewer, by their own skip or everyone's. */
export async function getSkippedEpisodes(
  db: DbOrTx,
  userId: string,
  episodes: EpisodeTarget[],
): Promise<EpisodeTarget[]> {
  if (episodes.length === 0) {
    return []
  }
  const t = cinemaSkippedEpisodes
  const rows = await db
    .selectDistinct({
      tmdbSeriesId: t.tmdbSeriesId,
      seasonNumber: t.seasonNumber,
      episodeNumber: t.episodeNumber,
    })
    .from(t)
    .where(
      and(
        or(...episodes.map(isSkipOf)),
        or(eq(t.userId, userId), isNull(t.userId)),
      ),
    )
  return rows.map((row) => ({ kind: 'episode', ...row }))
}
