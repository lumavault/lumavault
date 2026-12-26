// How a Download job for a fresh episode keeps looking for a copy and holds out for 1080p.
import { DAY_MS } from '#/data/cinema/download-job/constants.js'
import { airDateForReleaseTime } from '#/data/cinema/download-job/release.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import {
  isBadHash,
  isHigherPreset,
  isKnownToLack,
  matchPreset,
  type AddonCandidate,
  type CandidateContext,
} from '#/lib/addons/index.js'
import { nextTryAfterFailure } from '#/lib/retry.js'

import {
  FRESH_HOLD_MS,
  FRESH_HOLD_PRESET,
  FRESH_STEADY_DAYS_AFTER_AIR_DATE,
  FRESH_STEADY_FAILURES,
  FRESH_STEADY_RETRY_MS,
} from './constants.js'

export interface RankRetry {
  rankFailures: number
  nextRankAt: Date
}

type FreshJob = Pick<DownloadJobRow, 'rankFailures' | 'firstOfferedAt'> & {
  releaseAt: Date
}

/** True while the job stores only copies at 1080p or better: 12 hours from its first offer. */
export function isHoldingOut(
  job: Pick<DownloadJobRow, 'firstOfferedAt'>,
  now: Date,
): boolean {
  return job.firstOfferedAt !== null && now < holdEnd(job.firstOfferedAt)
}

/** True when the candidate matches the hold's preset or a better one. */
export function meetsHold(
  candidate: AddonCandidate,
  runtimeMinutes: number | null,
): boolean {
  const preset = matchPreset(candidate, runtimeMinutes)
  return preset !== null && !isHigherPreset(FRESH_HOLD_PRESET, preset)
}

/**
 * True when the candidate's torrent already failed for the title, or was found to lack the job's
 * audio. A fresh episode skips such releases rather than try them again every half hour.
 */
export function failedBefore(
  candidate: AddonCandidate,
  context: CandidateContext,
): boolean {
  return (
    isBadHash(candidate, context) ||
    isKnownToLack(
      candidate,
      context,
      context.audioLanguage?.toLowerCase() ?? null,
    )
  )
}

/**
 * The next ranking try for a fresh episode job that stored nothing. The wait doubles from 1
 * minute as usual, but stays at 30 minutes until the day after the air date ends in UTC, then
 * doubles on up to the usual cap. It never runs past the end of the hold, so the job takes a
 * lower copy as soon as it may.
 */
export function freshReleaseRetry(job: FreshJob, now: Date): RankRetry {
  const steadyUntil =
    Date.parse(`${airDateForReleaseTime(job.releaseAt)}T00:00:00Z`) +
    FRESH_STEADY_DAYS_AFTER_AIR_DATE * DAY_MS
  const steady = now.getTime() < steadyUntil
  const rankFailures = steady
    ? Math.min(job.rankFailures + 1, FRESH_STEADY_FAILURES)
    : job.rankFailures + 1
  let next = nextTryAfterFailure(rankFailures, now).getTime()
  if (steady) {
    next = Math.min(next, now.getTime() + FRESH_STEADY_RETRY_MS)
  }
  if (isHoldingOut(job, now)) {
    next = Math.min(next, holdEnd(job.firstOfferedAt!).getTime())
  }
  return { rankFailures, nextRankAt: new Date(next) }
}

function holdEnd(firstOfferedAt: Date): Date {
  return new Date(firstOfferedAt.getTime() + FRESH_HOLD_MS)
}
