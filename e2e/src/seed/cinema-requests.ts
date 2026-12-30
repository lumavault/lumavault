import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { DownloadStep } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import pg from 'pg'

import {
  addFile,
  addLibraryTitles,
  airDateIn,
  hasFile,
  SEED_MOVIES,
  SEED_SHOWS,
  type SeedJob,
  type Title,
} from './cinema-requests-titles'
import { requireLocalStack, storePlayableMedia } from './cinema-video'
import { SEED_MEMBER } from './constants'
import type { SeedContext } from './context'
import { householdMember } from './household-member'
import { signInSuperAdmin, type SeedSession } from './session'

const DAY_MS = 24 * 60 * 60 * 1000
const GIB = 1024n ** 3n
const REPORT_MS = 1_000
const TOTAL_BYTES = 4n * GIB
// How long the made-up downloader takes for the episode that keeps downloading, over and over,
// and for the one that finishes.
const DOWNLOAD_SECONDS = 600
const FINISH_SECONDS = 60
// The API first asks sources for an episode this many days before its air date.
const RELEASE_LEAD_DAYS = 1
// What ranking leaves on a job when no source has the title.
const UNAVAILABLE_ERROR = 'No source offered an acceptable copy.'
// So far off that a downloader running beside the scenario never claims a queued job.
const FAR_OFF = '2099-01-01T00:00:00Z'
// One offer at an address no downloader can reach, so a queued job counts as waiting in line.
const CANDIDATES = JSON.stringify([
  {
    sourceId: 'seed',
    sourceName: 'Seed',
    streamTitle: 'Seed.Requests.1080p.mkv',
    transport: 'https',
    httpsUrl: 'https://seed.invalid/requests.mkv',
    resolutionHeight: 1080,
  },
])

/** A downloading job this run reports progress for. */
interface RunningJob {
  readonly id: string
  readonly leaseToken: string
  readonly title: Title
  readonly finishes: boolean
}

/** The IDs of the files each title has now, in the titles' order. */
async function getFileIds(
  db: pg.Client,
  titles: Title[],
): Promise<(string | undefined)[]> {
  const { rows } = await db.query<{ id: string; title_id: string }>(
    `select id, coalesce(movie_id, episode_id) as title_id
     from cinema.media_files
     where coalesce(movie_id, episode_id) = any($1)`,
    [titles.map((title) => title.libraryId)],
  )
  return titles.map(
    (title) => rows.find((row) => row.title_id === title.libraryId)?.id,
  )
}

/** Adds one job of a title with the viewer's request on it, and returns it when it is running. */
async function addJob(
  db: pg.Client,
  viewerId: string,
  title: Title,
  job: SeedJob,
  mediaFileId: string | null,
): Promise<RunningJob | null> {
  const downloading = job.status === 'downloading'
  const leaseToken = downloading ? randomUUID() : null
  // A job that waits for its release has not been ranked, and one that failed found no copy.
  const ranked = job.status !== 'unavailable' && job.airsInDays === undefined
  const releaseAt =
    job.airsInDays === undefined
      ? null
      : new Date(
          Date.parse(`${airDateIn(job.airsInDays)}T00:00:00Z`) -
            RELEASE_LEAD_DAYS * DAY_MS,
        )
  // A job's last change is when it ended, and the lease is as long as the one a claim gives.
  const { rows } = await db.query<{ id: string }>(
    `insert into cinema.download_jobs
       (tmdb_movie_id, tmdb_series_id, season_number, episode_number, display_title,
        episode_title, priority, status, candidates, error, release_at, next_rank_at,
        downloader_step, lease_token, lease_expires_at, total_bytes, media_file_id,
        not_before, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 'medium', $7, $8, $9, $10, $10, $11, $12,
             case when $12::uuid is null then null else now() + interval '2 minutes' end,
             $13, $14, $15, now() - $16 * interval '1 hour', now() - $17 * interval '1 hour')
     returning id`,
    [
      ...title.target,
      title.displayTitle,
      title.episodeTitle,
      job.status,
      ranked ? CANDIDATES : null,
      job.status === 'unavailable' ? UNAVAILABLE_ERROR : null,
      releaseAt,
      downloading ? 'downloading' : null,
      leaseToken,
      downloading ? TOTAL_BYTES : null,
      mediaFileId,
      job.status === 'queued' ? FAR_OFF : null,
      job.askedHoursAgo,
      job.endedHoursAgo ?? job.askedHoursAgo,
    ],
  )
  const id = rows[0]!.id
  await db.query(
    `insert into cinema.requests (user_id, job_id, priority, auto_queued, created_at)
     values ($1, $2, 'medium', $3, now() - $4 * interval '1 hour')`,
    [viewerId, id, job.autoQueued ?? false, job.askedHoursAgo],
  )
  return leaseToken
    ? { id, leaseToken, title, finishes: job.finishes ?? false }
    : null
}

/**
 * Puts every seeded title back to its first state: its library row, its file when its newest job
 * is ready and none otherwise, and its jobs with the viewer's requests. Jobs and requests left by
 * an earlier run, or made on these titles since, are replaced. Returns the downloading jobs.
 */
async function resetTitles(
  ctx: SeedContext,
  db: pg.Client,
  admin: SeedSession,
  viewerId: string,
): Promise<RunningJob[]> {
  const titles = await addLibraryTitles(db)
  const before = await getFileIds(db, titles)
  // An earlier run gave the episode that finishes its file.
  const stale = before.flatMap((id, i) =>
    id && !hasFile(titles[i]!) ? [id] : [],
  )
  if (stale.length > 0) {
    const { failures } = await admin.cinema.deleteMediaFiles({
      mediaFileIds: stale,
    })
    if (failures.length > 0) {
      throw new Error('could not delete the file an earlier run stored')
    }
  }
  const missing = titles.filter((title, i) => hasFile(title) && !before[i])
  if (missing.length > 0) {
    ctx.log(`Making ${missing.length} test videos`)
  }
  const stored = await Promise.all(
    missing.map(({ media }) => storePlayableMedia(ctx, media)),
  )

  const running: RunningJob[] = []
  await db.query('begin')
  await db.query(
    `delete from cinema.download_jobs
     where tmdb_movie_id = any($1) or tmdb_series_id = any($2)`,
    [SEED_MOVIES.map((m) => m.tmdbId), SEED_SHOWS.map((s) => s.tmdbId)],
  )
  for (const [i, title] of titles.entries()) {
    const media = stored[missing.indexOf(title)]
    const fileId = media
      ? await addFile(db, title, media)
      : hasFile(title)
        ? before[i]!
        : null
    for (const [n, job] of title.jobs.entries()) {
      // Only the newest job still has its file.
      const newest = n === title.jobs.length - 1
      const added = await addJob(
        db,
        viewerId,
        title,
        job,
        newest ? fileId : null,
      )
      if (added) {
        running.push(added)
      }
    }
  }
  await db.query('commit')
  return running
}

/** Stores the finished episode's file and ends its job ready, unless the job was cancelled. */
async function finish(
  ctx: SeedContext,
  db: pg.Client,
  job: RunningJob,
): Promise<void> {
  const media = await storePlayableMedia(ctx, job.title.media)
  await db.query('begin')
  const fileId = await addFile(db, job.title, media)
  const { rowCount } = await db.query(
    `update cinema.download_jobs
     set status = 'ready', media_file_id = $2, downloaded_bytes = total_bytes,
         downloader_step = null, lease_token = null, lease_expires_at = null,
         updated_at = now()
     where id = $1 and status = 'downloading' and lease_token = $3`,
    [job.id, fileId, job.leaseToken],
  )
  await db.query(rowCount ? 'commit' : 'rollback')
  ctx.log(
    rowCount
      ? `${job.title.displayTitle} is ready`
      : `${job.title.displayTitle} was cancelled, so it stays without a file`,
  )
}

/**
 * Stands in for the downloader: reports each running job's progress every second, so its lease
 * holds and its percent and time left move, and finishes the one that finishes. Ends when stopped
 * or when no job is left to report.
 */
async function reportProgress(
  ctx: SeedContext,
  db: pg.Client,
  { cinemaSources }: SeedSession,
  jobs: RunningJob[],
): Promise<void> {
  let running = jobs
  for (let seconds = 0; running.length > 0; seconds++) {
    const left: RunningJob[] = []
    for (const job of running) {
      if (ctx.signal?.aborted) {
        return
      }
      if (job.finishes && seconds >= FINISH_SECONDS) {
        await finish(ctx, db, job)
        continue
      }
      const length = job.finishes ? FINISH_SECONDS : DOWNLOAD_SECONDS
      const at = seconds % length
      const speed = TOTAL_BYTES / BigInt(length)
      const { cancelled } = await cinemaSources.reportDownloadProgress({
        jobId: job.id,
        leaseToken: job.leaseToken,
        downloadedBytes: speed * BigInt(at),
        totalBytes: TOTAL_BYTES,
        step: DownloadStep.DOWNLOADING,
        stats: {
          bytesPerSecond: speed,
          averageBytesPerSecond: speed,
          secondsLeft: length - at,
        },
      })
      if (cancelled) {
        ctx.log(`${job.title.displayTitle} was cancelled`)
        continue
      }
      left.push(job)
    }
    running = left
    await sleep(REPORT_MS)
  }
}

/**
 * Every state the Requests page in Cinema shows, for the household-member scenario's member: a
 * show with ready, downloading and queued episodes, one waiting for its air date and one
 * downloaded twice; a queued, a failed, a twice failed and a ready movie; a show whose episodes
 * are all ready; and a ready movie that arrived more than a week ago. Every title is in the
 * library, and the ready ones play. One episode keeps downloading until Ctrl-C and another turns
 * ready after a minute. A later run puts everything back.
 */
export async function cinemaRequests(ctx: SeedContext): Promise<void> {
  requireLocalStack(ctx)
  await householdMember(ctx)
  const admin = await signInSuperAdmin(ctx)

  const db = new pg.Client({ connectionString: ctx.databaseUrl })
  await db.connect()
  try {
    const viewer = await db.query<{ id: string }>(
      'select id from auth."user" where email = $1',
      [SEED_MEMBER.email],
    )
    const running = await resetTitles(ctx, db, admin, viewer.rows[0]!.id)
    ctx.log(
      `Added the requests of ${SEED_MEMBER.email}. Sign in to Cinema with that email and the ` +
        'sign-in link sent to it, then open /requests.',
    )
    ctx.log(
      'Reporting download progress. One episode turns ready in about a minute. Press Ctrl-C ' +
        'to stop.',
    )
    await reportProgress(ctx, db, admin, running)
  } finally {
    await db.end()
  }
}
