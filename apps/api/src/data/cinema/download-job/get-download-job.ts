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

import type { DownloadJobRow, DownloadTarget } from './types.js'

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

/** Matches jobs a viewer asked for. Jobs with none are upgrades. */
export function jobHasRequests(db: DbOrTx): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(cinemaRequests)
      .where(eq(cinemaRequests.jobId, cinemaDownloadJobs.id)),
  )
}

/**
 * The order queued jobs are claimed in: jobs a viewer asked for before upgrades, then Play now
 * and Wait for quality in one tier, then the highest priority, then the oldest. The claim and
 * the place in line both sort by it, so they never disagree.
 */
export function queueOrder(hasRequests: SQL): SQL[] {
  const t = cinemaDownloadJobs
  return [
    desc(hasRequests),
    whenReadyLast(),
    asc(t.priority),
    asc(t.createdAt),
    asc(t.id),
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
