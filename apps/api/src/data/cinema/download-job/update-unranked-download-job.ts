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

/** What a ranking was made for. A job that has changed since is ranked again instead. */
type RankedFor = Pick<DownloadJobRow, 'mode' | 'audioLanguage'>

function isUnrankedFor(jobId: string, rankedFor: RankedFor) {
  const t = cinemaDownloadJobs
  return and(
    isUnranked(jobId),
    eq(t.mode, rankedFor.mode),
    sql`${t.audioLanguage} is not distinct from ${rankedFor.audioLanguage}`,
  )
}

/**
 * Stores a queued job's ranked candidates, the quality preset they were ranked for, and the
 * title's original language, making it claimable. Null if the job moved on, or its mode or
 * audio language is no longer the one the candidates were ranked for.
 */
export async function setDownloadJobCandidates(
  db: DbOrTx,
  jobId: string,
  rankedFor: RankedFor,
  candidates: StoredCandidate[],
  ranking: Pick<DownloadJobRow, 'targetPreset' | 'originalLanguage'>,
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .update(cinemaDownloadJobs)
    .set({ candidates, ...ranking, rankFailures: 0, nextRankAt: null })
    .where(isUnrankedFor(jobId, rankedFor))
    .returning()
  return row ?? null
}

/**
 * Ends a queued job that has no acceptable candidate. With a target preset, also records the
 * preset its offers were ranked for. Null if the job moved on, or its mode or audio language is
 * no longer the one it was ranked for.
 */
export async function markDownloadJobUnavailable(
  db: DbOrTx,
  jobId: string,
  rankedFor: RankedFor,
  error: string,
  targetPreset?: DownloadJobRow['targetPreset'],
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .update(cinemaDownloadJobs)
    .set({ status: 'unavailable', error, targetPreset })
    .where(isUnrankedFor(jobId, rankedFor))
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
