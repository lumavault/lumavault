import {
  isActiveJob,
  isJobFor,
} from '#/data/cinema/download-job/get-download-job.js'
import {
  isPriorityAtLeast,
  isRelayMode,
} from '#/data/cinema/download-job/modes.js'
import type {
  DownloadJobRow,
  DownloadTarget,
} from '#/data/cinema/download-job/types.js'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { and, desc, eq, gt, inArray, or } from 'drizzle-orm'

import type { MyRequestItem, RemainingRequests, RequestRow } from './types.js'

/**
 * The viewer's own requests on active jobs, plus those whose job finished after the given time,
 * newest first, each with whether the viewer has finished watching the movie or episode.
 */
export async function getMyRequests(
  db: DbOrTx,
  userId: string,
  finishedSince: Date,
): Promise<MyRequestItem[]> {
  const rows = await db
    .select({
      request: cinemaRequests,
      job: cinemaDownloadJobs,
      movie: { id: cinemaMovies.id },
      series: { id: cinemaSeries.id },
      progress: { finished: cinemaWatchProgress.finished },
    })
    .from(cinemaRequests)
    .innerJoin(
      cinemaDownloadJobs,
      eq(cinemaDownloadJobs.id, cinemaRequests.jobId),
    )
    .leftJoin(
      cinemaMovies,
      eq(cinemaMovies.tmdbId, cinemaDownloadJobs.tmdbMovieId),
    )
    .leftJoin(
      cinemaSeries,
      eq(cinemaSeries.tmdbId, cinemaDownloadJobs.tmdbSeriesId),
    )
    .leftJoin(
      cinemaEpisodes,
      and(
        eq(cinemaEpisodes.seriesId, cinemaSeries.id),
        eq(cinemaEpisodes.seasonNumber, cinemaDownloadJobs.seasonNumber),
        eq(cinemaEpisodes.episodeNumber, cinemaDownloadJobs.episodeNumber),
      ),
    )
    .leftJoin(
      cinemaWatchProgress,
      and(
        or(
          eq(cinemaWatchProgress.episodeId, cinemaEpisodes.id),
          eq(cinemaWatchProgress.movieId, cinemaMovies.id),
        ),
        eq(cinemaWatchProgress.userId, userId),
      ),
    )
    .where(
      and(
        eq(cinemaRequests.userId, userId),
        or(isActiveJob(), gt(cinemaDownloadJobs.updatedAt, finishedSince)),
      ),
    )
    .orderBy(desc(cinemaRequests.createdAt), desc(cinemaRequests.id))
  return rows.map(({ request, job, movie, series, progress }) => ({
    request,
    job,
    libraryId: movie?.id ?? series?.id ?? null,
    finished: progress?.finished ?? false,
  }))
}

/** One of the viewer's own requests by ID, or null when it is missing or not theirs. */
export async function getMyRequestById(
  db: DbOrTx,
  userId: string,
  requestId: string,
): Promise<RequestRow | null> {
  const [row] = await db
    .select()
    .from(cinemaRequests)
    .where(
      and(
        eq(cinemaRequests.id, uuid(requestId)),
        eq(cinemaRequests.userId, userId),
      ),
    )
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ?? null
}

/** The newest job of each given title that the viewer has a request on. */
export async function getMyLatestRequestedJobs(
  db: DbOrTx,
  userId: string,
  targets: DownloadTarget[],
): Promise<DownloadJobRow[]> {
  if (targets.length === 0) {
    return []
  }
  const t = cinemaDownloadJobs
  const rows = await db
    .selectDistinctOn(
      [t.tmdbMovieId, t.tmdbSeriesId, t.seasonNumber, t.episodeNumber],
      { job: t },
    )
    .from(cinemaRequests)
    .innerJoin(t, eq(t.id, cinemaRequests.jobId))
    .where(and(eq(cinemaRequests.userId, userId), or(...targets.map(isJobFor))))
    .orderBy(
      t.tmdbMovieId,
      t.tmdbSeriesId,
      t.seasonNumber,
      t.episodeNumber,
      desc(t.createdAt),
      desc(t.id),
    )
  return rows.map((row) => row.job)
}

/**
 * Episodes of a series whose newest job the viewer has a request on that was auto-queued, so a
 * request the viewer made themselves on a later job wins. Jobs that ended without a file or were
 * cancelled are left out, since those episodes are not coming.
 */
export async function getMyAutoQueuedEpisodes(
  db: DbOrTx,
  userId: string,
  tmdbSeriesId: number,
): Promise<{ seasonNumber: number; episodeNumber: number }[]> {
  const t = cinemaDownloadJobs
  const rows = await db
    .selectDistinctOn([t.seasonNumber, t.episodeNumber], {
      seasonNumber: t.seasonNumber,
      episodeNumber: t.episodeNumber,
      autoQueued: cinemaRequests.autoQueued,
    })
    .from(cinemaRequests)
    .innerJoin(t, eq(t.id, cinemaRequests.jobId))
    .where(
      and(
        eq(cinemaRequests.userId, userId),
        eq(t.tmdbSeriesId, tmdbSeriesId),
        inArray(t.status, ['queued', 'downloading', 'ready']),
      ),
    )
    .orderBy(t.seasonNumber, t.episodeNumber, desc(t.createdAt), desc(t.id))
  return rows.flatMap((row) =>
    row.autoQueued && row.seasonNumber !== null && row.episodeNumber !== null
      ? [{ seasonNumber: row.seasonNumber, episodeNumber: row.episodeNumber }]
      : [],
  )
}

/**
 * Whether the newest job of a movie that the viewer has a request on was auto-queued for them, as
 * when they saved it to My List. A job that ended without a file or was cancelled does not count.
 */
export async function isMyMovieAutoQueued(
  db: DbOrTx,
  userId: string,
  tmdbMovieId: number,
): Promise<boolean> {
  const t = cinemaDownloadJobs
  const [row] = await db
    .select({ autoQueued: cinemaRequests.autoQueued })
    .from(cinemaRequests)
    .innerJoin(t, eq(t.id, cinemaRequests.jobId))
    .where(
      and(
        eq(cinemaRequests.userId, userId),
        eq(t.tmdbMovieId, tmdbMovieId),
        inArray(t.status, ['queued', 'downloading', 'ready']),
      ),
    )
    .orderBy(desc(t.createdAt), desc(t.id))
    .limit(1)
  return row?.autoQueued ?? false
}

/** The requests still on a job. */
export async function getRemainingRequests(
  db: DbOrTx,
  jobId: string,
): Promise<RemainingRequests> {
  const rows = await db
    .select({ priority: cinemaRequests.priority, mode: cinemaRequests.mode })
    .from(cinemaRequests)
    .where(eq(cinemaRequests.jobId, jobId))
  const priority = rows.reduce<RemainingRequests['priority']>(
    (best, row) =>
      best === null || !isPriorityAtLeast(best, row.priority)
        ? row.priority
        : best,
    null,
  )
  return {
    priority,
    hasRelayMode: rows.some((row) => isRelayMode(row.mode)),
  }
}
