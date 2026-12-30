import { getSeriesRequestJobs } from '#/data/cinema/download-job/get-series-request-jobs.js'
import { releaseTimeForAirDate } from '#/data/cinema/download-job/release.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import {
  markDownloadJobUnavailable,
  setDownloadJobRelease,
} from '#/data/cinema/download-job/update-unranked-download-job.js'
import { getLibraryEpisodeNumbers } from '#/data/cinema/episode/get-library-episode-numbers.js'
import { getMyListSeriesTmdbIds } from '#/data/cinema/my-list/get-my-list-series-ids.js'
import { getLibrarySeriesTmdbIds } from '#/data/cinema/series/get-library-series-ids.js'
import { deleteUpcomingSeries } from '#/data/cinema/upcoming-series/delete-upcoming-series.js'
import { getAllUpcomingSeries } from '#/data/cinema/upcoming-series/get-upcoming-series.js'
import type { UpcomingSeriesRow } from '#/data/cinema/upcoming-series/types.js'
import { upsertUpcomingSeries } from '#/data/cinema/upcoming-series/upsert-upcoming-series.js'
import type { StoredUpcomingEpisode } from '#/db/schemas/cinema/upcoming.js'
import {
  createTmdbClient,
  stopsTmdbRun,
  TmdbError,
  type TmdbClient,
  type TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { EPISODE_GONE_REASON } from '#/workers/cinema-sources-jobs/index.js'

import {
  ENDED_STATUSES,
  UPCOMING_ENDED_READ_EVERY_MS,
  UPCOMING_READ_EVERY_MS,
} from './constants.js'
import { episodeKey, keepsEpisode, seasonsToRead, waitingJobs } from './plan.js'

export interface UpcomingSweepOptions {
  now?: () => Date
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

export interface UpcomingSweepSummary {
  /** Series read from TMDB and saved. */
  read: number
  /** Stored series dropped because they left the library and every My List. */
  removed: number
  /** Waiting jobs whose release time followed a moved air date. */
  moved: number
  /** Waiting jobs ended because TMDB no longer lists their episode. */
  dropped: number
  /** Series whose read failed, tried again next run. */
  failed: number
  /** True when TMDB was rate limiting or down, so the run stopped early. */
  stoppedByTmdb: boolean
  /** True when no TMDB key is set, so nothing was read. */
  notConfigured: boolean
}

type SeriesContext = Pick<ModuleContext, 'db'> & { tmdb: TmdbClient }

/**
 * Runs one pass: drops stored series nobody follows any more, then reads every library and My
 * List series that is due, never-read ones first. A series' own failure leaves it due for the
 * next run; a TMDB rate limit or outage stops the run and leaves the rest due.
 */
export async function sweepUpcomingSeries(
  ctx: Pick<ModuleContext, 'db' | 'config' | 'tmdb'>,
  options: UpcomingSweepOptions = {},
): Promise<UpcomingSweepSummary> {
  const summary: UpcomingSweepSummary = {
    read: 0,
    removed: 0,
    moved: 0,
    dropped: 0,
    failed: 0,
    stoppedByTmdb: false,
    notConfigured: false,
  }
  if (!ctx.config.tmdbApiKey?.trim()) {
    summary.notConfigured = true
    return summary
  }
  const tmdb = ctx.tmdb ?? createTmdbClient({ apiKey: ctx.config.tmdbApiKey })
  const now = options.now ?? (() => new Date())

  const [library, myList, stored] = await Promise.all([
    getLibrarySeriesTmdbIds(ctx.db),
    getMyListSeriesTmdbIds(ctx.db),
    getAllUpcomingSeries(ctx.db),
  ])
  const followed = new Set([...library, ...myList])
  summary.removed = await deleteUpcomingSeries(
    ctx.db,
    stored.filter((s) => !followed.has(s.tmdbId)).map((s) => s.tmdbId),
  )
  const storedById = new Map(stored.map((s) => [s.tmdbId, s]))
  const due = [
    ...[...followed].filter((id) => !storedById.has(id)),
    ...stored
      .filter((s) => followed.has(s.tmdbId) && s.dueAt <= now())
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
      .map((s) => s.tmdbId),
  ]

  for (const tmdbId of due) {
    if (options.shouldStop?.()) {
      break
    }
    try {
      const result = await readUpcomingSeries(
        { db: ctx.db, tmdb },
        tmdbId,
        storedById.get(tmdbId),
        now(),
      )
      if (result) {
        summary.read += 1
        summary.moved += result.moved
        summary.dropped += result.dropped
        continue
      }
      // A series TMDB no longer knows keeps what it has and is tried again next run.
    } catch (err) {
      if (err instanceof TmdbError && err.reason === 'not_configured') {
        summary.notConfigured = true
        return summary
      }
      options.onError?.(err)
      if (stopsTmdbRun(err)) {
        summary.stoppedByTmdb = true
        return summary
      }
    }
    summary.failed += 1
  }
  return summary
}

/** What one read of a series saved and did to its waiting jobs. */
export interface UpcomingSeriesRead {
  row: UpcomingSeriesRow
  moved: number
  dropped: number
}

/**
 * Reads one series and its seasons from TMDB, moves or ends its waiting jobs to match, and saves
 * the episodes it keeps. Null when TMDB does not know the series.
 */
export async function readUpcomingSeries(
  ctx: SeriesContext,
  tmdbId: number,
  stored: UpcomingSeriesRow | undefined,
  now: Date,
): Promise<UpcomingSeriesRead | null> {
  const series = await ctx.tmdb.getSeries(tmdbId)
  if (!series) {
    return null
  }
  const [jobs, libraryEpisodes] = await Promise.all([
    getSeriesRequestJobs(ctx.db, tmdbId),
    getLibraryEpisodeNumbers(ctx.db, tmdbId),
  ])
  const waiting = waitingJobs(jobs, now)
  const seasons = seasonsToRead(series, stored?.episodes ?? [], waiting, now)

  // A season TMDB cannot return is not read, so its jobs are not judged.
  const read = new Map<number, StoredUpcomingEpisode[]>()
  for (const seasonNumber of seasons) {
    const season = await ctx.tmdb.getSeason(tmdbId, seasonNumber)
    if (season) {
      read.set(
        seasonNumber,
        season.episodes.map((e) => ({
          seasonNumber,
          episodeNumber: e.episodeNumber,
          tmdbEpisodeId: e.tmdbId,
          title: e.title,
          airDate: e.airDate,
        })),
      )
    }
  }
  const listed = new Map(
    [...read.values()].flat().map((e) => [episodeKey(e), e]),
  )
  // Stored episodes of a listed season TMDB did not return are kept until a read answers.
  const unread = (stored?.episodes ?? []).filter(
    (e) => seasons.includes(e.seasonNumber) && !read.has(e.seasonNumber),
  )

  let moved = 0
  let dropped = 0
  for (const job of waiting) {
    if (!read.has(job.seasonNumber!)) {
      continue
    }
    const outcome = await followTmdb(
      ctx,
      job,
      listed.get(episodeKey(jobEpisode(job))),
    )
    if (outcome === 'moved') moved += 1
    if (outcome === 'dropped') dropped += 1
  }

  const latestJob = new Map<string, DownloadJobRow>()
  for (const job of jobs) {
    latestJob.set(episodeKey(jobEpisode(job)), job)
  }
  const inLibrary = new Set(libraryEpisodes.map(episodeKey))
  const row = await upsertUpcomingSeries(ctx.db, {
    tmdbId,
    title: series.title,
    posterPath: series.posterPath,
    status: series.status,
    dueAt: new Date(now.getTime() + readEvery(series)),
    episodes: [...listed.values(), ...unread]
      .filter((e) => keepsEpisode(e, { inLibrary, latestJob }, now))
      .sort(
        (a, b) =>
          a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber,
      ),
    seasons: series.seasons
      .map((s) => s.seasonNumber)
      .filter((n) => n > 0)
      .sort((a, b) => a - b),
  })
  return { row, moved, dropped }
}

function jobEpisode(job: DownloadJobRow) {
  return { seasonNumber: job.seasonNumber!, episodeNumber: job.episodeNumber! }
}

function readEvery(series: Pick<TmdbSeriesDetails, 'status'>): number {
  return series.status !== null && ENDED_STATUSES.includes(series.status)
    ? UPCOMING_ENDED_READ_EVERY_MS
    : UPCOMING_READ_EVERY_MS
}

// A waiting job follows its episode's new date, or ends when TMDB dropped the episode. An episode
// that lost its date is left for the jobs worker, which checks TMDB again at the old release time.
async function followTmdb(
  ctx: SeriesContext,
  job: DownloadJobRow,
  episode: StoredUpcomingEpisode | undefined,
): Promise<'moved' | 'dropped' | 'unchanged'> {
  if (!episode) {
    const row = await markDownloadJobUnavailable(
      ctx.db,
      job.id,
      job,
      EPISODE_GONE_REASON,
    )
    return row ? 'dropped' : 'unchanged'
  }
  const releaseAt = releaseTimeForAirDate(episode.airDate)
  if (releaseAt === null || releaseAt.getTime() === job.releaseAt?.getTime()) {
    return 'unchanged'
  }
  const row = await setDownloadJobRelease(ctx.db, job.id, releaseAt)
  return row ? 'moved' : 'unchanged'
}
