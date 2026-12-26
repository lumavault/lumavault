import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { sql } from 'drizzle-orm'

import type { DownloadJobRow, NewDownloadJob } from './types.js'

/**
 * Queues a job for a title, or returns null when the title already has an active job. A
 * concurrent insert for the same title waits for the other transaction, then returns null.
 */
export async function createDownloadJobIfNoneActive(
  db: DbOrTx,
  input: NewDownloadJob,
): Promise<DownloadJobRow | null> {
  const { target } = input
  const [row] = await db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId: target.kind === 'movie' ? target.tmdbMovieId : null,
      tmdbSeriesId: target.kind === 'episode' ? target.tmdbSeriesId : null,
      seasonNumber: target.kind === 'episode' ? target.seasonNumber : null,
      episodeNumber: target.kind === 'episode' ? target.episodeNumber : null,
      displayTitle: input.displayTitle,
      episodeTitle: input.episodeTitle ?? null,
      posterPath: input.posterPath ?? null,
      stillPath: input.stillPath ?? null,
      kind: input.kind,
      redownloadReason: input.redownloadReason ?? null,
      priority: input.priority,
      mode: input.mode,
      audioLanguage: input.audioLanguage ?? null,
      requestedAudioLanguage: input.audioLanguage ?? null,
      originalLanguage: input.originalLanguage ?? null,
      whenAudioMissing: input.whenAudioMissing,
      candidates: input.candidates ?? null,
      targetPreset: input.targetPreset ?? null,
      releaseAt: input.releaseAt ?? null,
      // The database clock, as the column default uses; undefined keeps that default.
      createdAt: input.queueDelayMs
        ? sql`now() + ${input.queueDelayMs} * interval '1 millisecond'`
        : undefined,
      // A job queued before its release is not ranked until then.
      nextRankAt: input.releaseAt ?? null,
    })
    .onConflictDoNothing()
    .returning()
  return row ?? null
}
