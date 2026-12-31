// When an episode counts as released, so a job queued before then waits for it.
import { DAY_MS, FRESH_RELEASE_DAYS, RELEASE_LEAD_DAYS } from './constants.js'
import type { DownloadJobRow } from './types.js'

/**
 * The release time for a TMDB air date (YYYY-MM-DD): 00:00 UTC, a set number of days before
 * the date. Null when the episode has no air date.
 */
export function releaseTimeForAirDate(airDate: string | null): Date | null {
  if (airDate === null) {
    return null
  }
  return new Date(
    Date.parse(`${airDate}T00:00:00Z`) - RELEASE_LEAD_DAYS * DAY_MS,
  )
}

/** The TMDB air date (YYYY-MM-DD) a release time was made from, the inverse of releaseTimeForAirDate. */
export function airDateForReleaseTime(releaseAt: Date): string {
  return new Date(releaseAt.getTime() + RELEASE_LEAD_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10)
}

/** True when a title with this air date is out: it has a date and its release time has passed. */
export function isReleased(airDate: string | null, now: Date): boolean {
  const releaseAt = releaseTimeForAirDate(airDate)
  return releaseAt !== null && releaseAt <= now
}

/** True when a movie with this TMDB release date is out: its date is today or earlier, in UTC. */
export function isMovieReleased(
  releaseDate: string | null,
  now: Date,
): boolean {
  return releaseDate !== null && releaseDate <= now.toISOString().slice(0, 10)
}

/** True when the job's release time is still ahead, so no source may be asked for it yet. */
export function isWaitingForRelease(
  job: Pick<DownloadJobRow, 'releaseAt'>,
  now: Date,
): boolean {
  return job.releaseAt !== null && job.releaseAt > now
}

/**
 * True when the job was queued before its release time, so its air date is read again from
 * TMDB before sources are asked, in case it moved.
 */
export function wasQueuedBeforeRelease(
  job: Pick<DownloadJobRow, 'releaseAt' | 'createdAt'>,
): boolean {
  return job.releaseAt !== null && job.releaseAt > job.createdAt
}

/**
 * True for a Download job for an episode within a set number of days of its release time. Such
 * a job keeps looking for a copy instead of ending Unavailable when none is acceptable.
 */
export function isFreshRelease<
  T extends Pick<DownloadJobRow, 'mode' | 'releaseAt'>,
>(job: T, now: Date): job is T & { releaseAt: Date } {
  return (
    job.mode === 'when_ready' &&
    job.releaseAt !== null &&
    now.getTime() < job.releaseAt.getTime() + FRESH_RELEASE_DAYS * DAY_MS
  )
}

/**
 * True for a queued fresh release (see isFreshRelease) past its release time with no candidates
 * chosen yet and no wait for storage: the viewers' Looking for release step. It holds no place
 * in line. A job held for storage stays Low storage and keeps its place.
 */
export function isLookingForRelease(
  job: Pick<
    DownloadJobRow,
    'status' | 'candidates' | 'waitReason' | 'mode' | 'releaseAt'
  >,
  now: Date,
): boolean {
  return (
    job.status === 'queued' &&
    job.candidates === null &&
    job.waitReason === null &&
    !isWaitingForRelease(job, now) &&
    isFreshRelease(job, now)
  )
}

/** True until the end of the job's TMDB air date in UTC. False for a job with no release time. */
export function isBeforeAirDateEnds(
  job: Pick<DownloadJobRow, 'releaseAt'>,
  now: Date,
): boolean {
  if (job.releaseAt === null) {
    return false
  }
  const airDateEnds =
    Date.parse(`${airDateForReleaseTime(job.releaseAt)}T00:00:00Z`) + DAY_MS
  return now.getTime() < airDateEnds
}
