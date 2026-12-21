import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'

import type {
  DownloadJobKindValue,
  DownloadJobRow,
  DownloadTarget,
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
 * Orders Play now and Wait for quality jobs before When ready ones (false sorts first), in one
 * tier, matching the claim index.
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
 * now and Wait for quality in one tier, then the highest priority, then the oldest, then season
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

/** How many jobs of one kind are queued or downloading. */
export async function countActiveDownloadJobs(
  db: DbOrTx,
  kind: DownloadJobKindValue,
): Promise<number> {
  const t = cinemaDownloadJobs
  const [row] = await db
    .select({ active: count() })
    .from(t)
    .where(and(eq(t.kind, kind), isActiveJob()))
  return row?.active ?? 0
}
