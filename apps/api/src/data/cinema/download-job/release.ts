// When an episode counts as released, so a job queued before then waits for it.
import { RELEASE_LEAD_DAYS } from './constants.js'
import type { DownloadJobRow } from './types.js'

const DAY_MS = 24 * 60 * 60 * 1000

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

/** True when a title with this air date is out: it has a date and its release time has passed. */
export function isReleased(airDate: string | null, now: Date): boolean {
  const releaseAt = releaseTimeForAirDate(airDate)
  return releaseAt !== null && releaseAt <= now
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
