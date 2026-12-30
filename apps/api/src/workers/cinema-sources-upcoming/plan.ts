// What one read of a series covers and keeps, worked out from TMDB, the store and the jobs.
import {
  DAY_MS,
  FRESH_RELEASE_DAYS,
} from '#/data/cinema/download-job/constants.js'
import {
  isReleased,
  isWaitingForRelease,
  releaseTimeForAirDate,
} from '#/data/cinema/download-job/release.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import type { StoredUpcomingEpisode } from '#/db/schemas/cinema/upcoming.js'
import type { TmdbSeriesDetails } from '#/lib/tmdb/index.js'

/** A season and episode number pair as a map key. */
export function episodeKey(e: {
  seasonNumber: number
  episodeNumber: number
}): string {
  return `${e.seasonNumber}x${e.episodeNumber}`
}

/** Queued jobs with no copy picked whose release time is still ahead. */
export function waitingJobs(
  jobs: DownloadJobRow[],
  now: Date,
): DownloadJobRow[] {
  return jobs.filter(
    (j) =>
      j.status === 'queued' &&
      j.candidates === null &&
      isWaitingForRelease(j, now),
  )
}

/**
 * The numbered seasons TMDB lists that this read fetches: from the earliest one holding a stored
 * episode, a waiting job, or the latest started season (the first season when none has started),
 * through the last one. Specials are never read.
 */
export function seasonsToRead(
  series: Pick<TmdbSeriesDetails, 'seasons'>,
  stored: StoredUpcomingEpisode[],
  waiting: DownloadJobRow[],
  now: Date,
): number[] {
  const listed = series.seasons
    .filter((s) => s.seasonNumber > 0)
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
  if (listed.length === 0) {
    return []
  }
  // The latest started season holds any episode released in the last 14 days on a first read.
  const started = listed.filter((s) => isReleased(s.airDate, now)).at(-1)
  const start = Math.min(
    started?.seasonNumber ?? listed[0]!.seasonNumber,
    ...stored.map((e) => e.seasonNumber),
    ...waiting.flatMap((j) => (j.seasonNumber! > 0 ? [j.seasonNumber!] : [])),
  )
  return listed.map((s) => s.seasonNumber).filter((n) => n >= start)
}

/**
 * True when a TMDB episode stays in the store: it has no date, is not released yet, or was
 * released within the last 14 days and is neither in the library nor done with its job.
 */
export function keepsEpisode(
  episode: StoredUpcomingEpisode,
  context: { inLibrary: Set<string>; latestJob: Map<string, DownloadJobRow> },
  now: Date,
): boolean {
  const releaseAt = releaseTimeForAirDate(episode.airDate)
  if (releaseAt === null || releaseAt > now) {
    return true
  }
  const key = episodeKey(episode)
  const job = context.latestJob.get(key)
  const jobEnded =
    job !== undefined && job.status !== 'queued' && job.status !== 'downloading'
  return (
    !context.inLibrary.has(key) &&
    !jobEnded &&
    now.getTime() < releaseAt.getTime() + FRESH_RELEASE_DAYS * DAY_MS
  )
}
