import type { DbOrTx } from '#/db/index.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { and, eq, isNull, sql } from 'drizzle-orm'

import type { DownloadJobRow } from './types.js'

// Only a job still queued without candidates may change, so a job cancelled while its sources
// were asked stays cancelled.
function isUnranked(jobId: string) {
  const t = cinemaDownloadJobs
  return and(eq(t.id, jobId), eq(t.status, 'queued'), isNull(t.candidates))
}

/**
 * Stores a queued job's ranked candidates and the title's original language, making it
 * claimable. Null if the job moved on, or its mode or audio language is no longer the one the
 * candidates were ranked for.
 */
export async function setDownloadJobCandidates(
  db: DbOrTx,
  jobId: string,
  rankedFor: Pick<DownloadJobRow, 'mode' | 'audioLanguage'>,
  candidates: StoredCandidate[],
  originalLanguage: string | null,
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .update(cinemaDownloadJobs)
    .set({ candidates, originalLanguage, rankFailures: 0, nextRankAt: null })
    .where(
      and(
        isUnranked(jobId),
        eq(cinemaDownloadJobs.mode, rankedFor.mode),
        sql`${cinemaDownloadJobs.audioLanguage} is not distinct from ${rankedFor.audioLanguage}`,
      ),
    )
    .returning()
  return row ?? null
}

/** Ends a queued job that has no acceptable candidate. Null if the job moved on. */
export async function markDownloadJobUnavailable(
  db: DbOrTx,
  jobId: string,
  error: string,
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .update(cinemaDownloadJobs)
    .set({ status: 'unavailable', error })
    .where(isUnranked(jobId))
    .returning()
  return row ?? null
}

/** Records a ranking pass that got no answer and when to rank the job again. Null if the job moved on. */
export async function deferDownloadJobRanking(
  db: DbOrTx,
  jobId: string,
  retry: { rankFailures: number; nextRankAt: Date },
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .update(cinemaDownloadJobs)
    .set(retry)
    .where(isUnranked(jobId))
    .returning()
  return row ?? null
}

/**
 * Saves an episode's release time read again from TMDB, and ranks the job no sooner than that.
 * Null if the job moved on.
 */
export async function setDownloadJobRelease(
  db: DbOrTx,
  jobId: string,
  releaseAt: Date,
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .update(cinemaDownloadJobs)
    .set({ releaseAt, nextRankAt: releaseAt })
    .where(isUnranked(jobId))
    .returning()
  return row ?? null
}
