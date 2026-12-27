import type { AudioTitle } from '#/data/cinema/title-audio/types.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'

import type {
  DownloadJobKindValue,
  DownloadJobRow,
  DownloadTarget,
  RedownloadReasonValue,
  RequestedTitleJob,
} from './types.js'

/** Matches jobs for one movie or episode. */
export function isJobFor(target: DownloadTarget): SQL {
  const t = cinemaDownloadJobs
  return target.kind === 'movie'
    ? eq(t.tmdbMovieId, target.tmdbMovieId)
    : and(
        eq(t.tmdbSeriesId, target.tmdbSeriesId),
        eq(t.seasonNumber, target.seasonNumber),
        eq(t.episodeNumber, target.episodeNumber),
      )!
}

/** The movie or episode a job row fetches. */
export function downloadJobTarget(row: DownloadJobRow): DownloadTarget {
  if (row.tmdbMovieId !== null) {
    return { kind: 'movie', tmdbMovieId: row.tmdbMovieId }
  }
  return {
    kind: 'episode',
    tmdbSeriesId: row.tmdbSeriesId!,
    seasonNumber: row.seasonNumber!,
    episodeNumber: row.episodeNumber!,
  }
}

/** Matches queued and downloading jobs, the ones a title may have only one of. */
export function isActiveJob(): SQL {
  return inArray(cinemaDownloadJobs.status, ['queued', 'downloading'])
}

/**
 * Orders Play now jobs before Download ones (false sorts first), matching the claim index.
 */
export function whenReadyLast(): SQL {
  return sql`(${cinemaDownloadJobs.mode} = 'when_ready')`
}

/**
 * Breaks ties between jobs queued at the same moment by season, then episode, so a season
 * request, whose episodes share one created time, downloads from its first episode.
 */
export function episodeOrder(): SQL[] {
  const t = cinemaDownloadJobs
  return [asc(t.seasonNumber), asc(t.episodeNumber), asc(t.id)]
}

/**
 * The order queued jobs are claimed in: requests, then upgrades, then re-downloads, then Play
 * now before Download, then the highest priority, then the oldest, then season
 * and episode. The claim, the place in line and the Portal queue all sort by it, so they never
 * disagree.
 */
export function queueOrder(): SQL[] {
  const t = cinemaDownloadJobs
  return [
    asc(t.kind),
    whenReadyLast(),
    asc(t.priority),
    asc(t.createdAt),
    ...episodeOrder(),
  ]
}

/** The title's queued or downloading job, or null. */
export async function getActiveDownloadJob(
  db: DbOrTx,
  target: DownloadTarget,
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .select()
    .from(cinemaDownloadJobs)
    .where(and(isJobFor(target), isActiveJob()))
    .limit(1)
  return row ?? null
}

/** The newest job of each given title that has one. Titles without jobs are left out. */
export async function getLatestDownloadJobs(
  db: DbOrTx,
  targets: DownloadTarget[],
): Promise<DownloadJobRow[]> {
  if (targets.length === 0) {
    return []
  }
  const t = cinemaDownloadJobs
  return db
    .selectDistinctOn([
      t.tmdbMovieId,
      t.tmdbSeriesId,
      t.seasonNumber,
      t.episodeNumber,
    ])
    .from(t)
    .where(or(...targets.map(isJobFor)))
    .orderBy(
      t.tmdbMovieId,
      t.tmdbSeriesId,
      t.seasonNumber,
      t.episodeNumber,
      desc(t.createdAt),
      desc(t.id),
    )
}

/** Matches a movie's jobs, or those of every episode of a show. */
function isTitleJob(title: AudioTitle): SQL {
  const t = cinemaDownloadJobs
  return eq(
    title.kind === 'movie' ? t.tmdbMovieId : t.tmdbSeriesId,
    title.tmdbId,
  )
}

/** The status and languages of a title's queued and downloading jobs that a viewer requested. */
export async function getRequestedTitleDownloadJobs(
  db: DbOrTx,
  title: AudioTitle,
): Promise<RequestedTitleJob[]> {
  const t = cinemaDownloadJobs
  return db
    .select({
      status: t.status,
      originalLanguage: t.originalLanguage,
      audioLanguage: t.audioLanguage,
      requestedAudioLanguage: t.requestedAudioLanguage,
    })
    .from(t)
    .where(
      and(
        isTitleJob(title),
        isActiveJob(),
        exists(
          db
            .select({ id: cinemaRequests.id })
            .from(cinemaRequests)
            .where(eq(cinemaRequests.jobId, t.id)),
        ),
      ),
    )
}

/**
 * Locks a movie's queued job, or those of every episode of a show, in episode order, so the
 * caller can change them before any is claimed.
 */
export async function getQueuedTitleDownloadJobsForUpdate(
  tx: DbOrTx,
  title: AudioTitle,
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return tx
    .select()
    .from(t)
    .where(and(isTitleJob(title), eq(t.status, 'queued')))
    .orderBy(...episodeOrder())
    .for('update')
}

/** How many re-downloads queued for the given reason are queued or downloading. */
export async function countActiveRedownloads(
  db: DbOrTx,
  reason: RedownloadReasonValue,
): Promise<number> {
  return db.$count(
    cinemaDownloadJobs,
    and(eq(cinemaDownloadJobs.redownloadReason, reason), isActiveJob()),
  )
}

/** The show of each queued or downloading job of one kind, null for a movie's job. */
export async function getActiveDownloadJobShows(
  db: DbOrTx,
  kind: DownloadJobKindValue,
): Promise<{ tmdbSeriesId: number | null }[]> {
  const t = cinemaDownloadJobs
  return db
    .select({ tmdbSeriesId: t.tmdbSeriesId })
    .from(t)
    .where(and(eq(t.kind, kind), isActiveJob()))
}
