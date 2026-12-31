import type { DbOrTx } from '#/db/index.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm'

import { CHECK_NOW_RECHECK_MS } from './constants.js'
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

/** When to rank a job again after a pass that stored nothing, and what else to save with it. */
interface RankingRetry {
  rankFailures: number
  nextRankAt: Date
  targetPreset?: DownloadJobRow['targetPreset']
  firstOfferedAt?: Date | null
}

// True while no pass has answered the job's last Check now press: the press makes the job due at
// the press itself, and every pass then moves the next check later.
function isDueFromPress(
  job: DownloadJobRow,
): job is DownloadJobRow & { checkNowPressedAt: Date } {
  return (
    job.checkNowPressedAt !== null &&
    job.nextRankAt?.getTime() === job.checkNowPressedAt.getTime()
  )
}

// When to rank the job next, given the retry its pass worked out. A pass that answers a Check now
// press is an extra one: it adds no step to the backoff, and the next check comes no later than a
// set time after the press.
function withCheckNow(
  job: DownloadJobRow,
  retry: RankingRetry,
  pressedWhenRead?: Date | null,
): RankingRetry {
  if (!isDueFromPress(job)) {
    return retry
  }
  const pressedAt = job.checkNowPressedAt
  // Pressed after the pass read the job, so sources are still to be asked for this press.
  if (
    pressedWhenRead !== undefined &&
    pressedWhenRead?.getTime() !== pressedAt.getTime()
  ) {
    return { ...retry, nextRankAt: pressedAt }
  }
  const latest = new Date(pressedAt.getTime() + CHECK_NOW_RECHECK_MS)
  return {
    ...retry,
    rankFailures: job.rankFailures,
    nextRankAt: retry.nextRankAt < latest ? retry.nextRankAt : latest,
  }
}

// Saves a retry on the job the condition matches, allowing for a Check now press. With the
// press the pass saw when it read the job, a later press keeps the job due.
async function saveRankingRetry(
  db: DbOrTx,
  condition: SQL | undefined,
  retry: RankingRetry,
  pressedWhenRead?: Date | null,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  return db.transaction(async (tx) => {
    const [job] = await tx.select().from(t).where(condition).for('update')
    if (!job) {
      return null
    }
    const [row] = await tx
      .update(t)
      .set(withCheckNow(job, retry, pressedWhenRead))
      .where(eq(t.id, job.id))
      .returning()
    return row ?? null
  })
}

/** What a ranking pass that stored candidates saves on the job. */
export interface RankedCandidates {
  candidates: StoredCandidate[]
  targetPreset: DownloadJobRow['targetPreset']
  originalLanguage: string | null
  firstOfferedAt: Date | null
}

/**
 * Stores a queued job's ranked candidates, the quality preset they were ranked for, the title's
 * original language and when a source first offered a copy, making it claimable. Null if the job
 * moved on, or its mode or audio language is no longer the one the candidates were ranked for.
 */
export async function setDownloadJobCandidates(
  db: DbOrTx,
  jobId: string,
  rankedFor: RankedFor,
  ranked: RankedCandidates,
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .update(cinemaDownloadJobs)
    .set({ ...ranked, rankFailures: 0, nextRankAt: null })
    .where(isUnrankedFor(jobId, rankedFor))
    .returning()
  return row ?? null
}

/**
 * Records a ranking pass that stored nothing for a job that keeps looking: when to rank it
 * again, the quality preset its offers were ranked for, and when a source first offered a copy.
 * Null if the job moved on, or its mode or audio language is no longer the one it was ranked for.
 */
export async function retryDownloadJobRanking(
  db: DbOrTx,
  jobId: string,
  rankedFor: RankedFor & Pick<DownloadJobRow, 'checkNowPressedAt'>,
  retry: RankingRetry & { firstOfferedAt: Date | null },
): Promise<DownloadJobRow | null> {
  return saveRankingRetry(
    db,
    isUnrankedFor(jobId, rankedFor),
    retry,
    rankedFor.checkNowPressedAt,
  )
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
  return saveRankingRetry(db, isUnranked(jobId), retry)
}

/**
 * Saves an episode's release time read again from TMDB, and ranks the job no sooner than that. A
 * Check now press not answered yet keeps the job due at the press, unless the new release time is
 * later. Null if the job moved on.
 */
export async function setDownloadJobRelease(
  db: DbOrTx,
  jobId: string,
  releaseAt: Date,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(t)
      .where(isUnranked(jobId))
      .for('update')
    if (!job) {
      return null
    }
    const keepsPress = isDueFromPress(job) && releaseAt <= job.checkNowPressedAt
    const [row] = await tx
      .update(t)
      .set({
        releaseAt,
        nextRankAt: keepsPress ? job.checkNowPressedAt : releaseAt,
      })
      .where(eq(t.id, job.id))
      .returning()
    return row ?? null
  })
}

/** Records that the candidate sweep asked sources for a queued job with no candidates. */
export async function setDownloadJobLastChecked(
  db: DbOrTx,
  jobId: string,
  at: Date,
): Promise<void> {
  await db
    .update(cinemaDownloadJobs)
    .set({ lastCheckedAt: at })
    .where(isUnranked(jobId))
}

/** Records a Check now press on a queued job with no candidates and makes the job due at once. */
export async function pressDownloadJobCheckNow(
  db: DbOrTx,
  jobId: string,
  at: Date,
): Promise<void> {
  await db
    .update(cinemaDownloadJobs)
    .set({ checkNowPressedAt: at, nextRankAt: at })
    .where(isUnranked(jobId))
}
