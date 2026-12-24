import pg from 'pg'

import { LOOPBACK_HOSTS } from './constants'
import type { SeedContext } from './context'
import { signInSuperAdmin } from './session'

interface SeedJob {
  /** Fixed, so a second run finds the job and the test plan can name it. */
  readonly id: string
  /** A real TMDB movie, so sources can be asked about it. */
  readonly tmdbMovieId: number
  readonly displayTitle: string
  readonly kind: 'request' | 'upgrade' | 'redownload'
  readonly mode: 'when_ready' | 'asap'
  /** The quality preset the job was ranked for. */
  readonly targetPreset: '4k' | '1080p' | 'play_now'
  /** The audio language asked for and the one the job fell back to; omitted for the original. */
  readonly audio?: { readonly requested: string; readonly language: string }
  readonly redownloadReason?: 'conversion_rule' | 'missing_audio'
  /** Omitted for a cancelled job. A downloading job holds a worker slot; a queued one waits. */
  readonly status?: 'downloading' | 'queued'
}

// One offer for the two live jobs, at an address no downloader can reach.
const LIVE_CANDIDATES = JSON.stringify([
  {
    sourceId: 'seed',
    sourceName: 'Seed',
    streamTitle: 'Seed.Job.Classes.2160p.mkv',
    transport: 'https',
    httpsUrl: 'https://seed.invalid/job-classes.mkv',
    resolutionHeight: 2160,
  },
])
const GIB = 1024 ** 3

/**
 * One finished job of each class (a Download request, a Play now request, and the two automatic
 * kinds), then two live requests: one in a worker slot and one waiting in the queue.
 */
export const SEED_JOBS: readonly SeedJob[] = [
  {
    id: '5eed0000-0000-4000-8000-000000000001',
    tmdbMovieId: 603,
    displayTitle: 'The Matrix (1999)',
    kind: 'request',
    mode: 'when_ready',
    targetPreset: '4k',
  },
  {
    id: '5eed0000-0000-4000-8000-000000000002',
    tmdbMovieId: 329865,
    displayTitle: 'Arrival (2016)',
    kind: 'request',
    mode: 'asap',
    targetPreset: 'play_now',
    audio: { requested: 'hi', language: 'en' },
  },
  {
    id: '5eed0000-0000-4000-8000-000000000003',
    tmdbMovieId: 27205,
    displayTitle: 'Inception (2010)',
    kind: 'upgrade',
    mode: 'when_ready',
    targetPreset: '4k',
  },
  {
    id: '5eed0000-0000-4000-8000-000000000004',
    tmdbMovieId: 157336,
    displayTitle: 'Interstellar (2014)',
    kind: 'redownload',
    mode: 'when_ready',
    targetPreset: '1080p',
    audio: { requested: 'hi', language: 'hi' },
    redownloadReason: 'missing_audio',
  },
  {
    id: '5eed0000-0000-4000-8000-000000000005',
    tmdbMovieId: 438631,
    displayTitle: 'Dune (2021)',
    kind: 'request',
    mode: 'asap',
    targetPreset: 'play_now',
    status: 'downloading',
  },
  {
    id: '5eed0000-0000-4000-8000-000000000006',
    tmdbMovieId: 496243,
    displayTitle: 'Parasite (2019)',
    kind: 'request',
    mode: 'when_ready',
    targetPreset: '4k',
    audio: { requested: 'ko', language: 'ko' },
    status: 'queued',
  },
]

// The job row, then its log: only a request starts with a requested event, which names the
// viewer who asked. The oldest account, the Super-Admin, stands in for that viewer. False when
// an earlier run already added the job.
async function addJob(db: pg.Client, job: SeedJob): Promise<boolean> {
  const status = job.status ?? 'cancelled'
  const live = status !== 'cancelled'
  const downloading = status === 'downloading'
  // The lease outlives any review, so the lease sweep leaves the downloading job in its slot.
  const { rowCount } = await db.query(
    `insert into cinema.download_jobs
       (id, tmdb_movie_id, display_title, kind, priority, mode, status, target_preset,
        original_language, audio_language, requested_audio_language, redownload_reason,
        candidates, downloader_step, lease_token, lease_expires_at, downloaded_bytes,
        total_bytes)
     values ($1, $2, $3, $4, 'medium', $5, $6, $7, 'en', $8, $9, $10, $11, $12, $13,
             case when $13::uuid is null then null else now() + interval '30 days' end,
             $14, $15)
     on conflict (id) do nothing`,
    [
      job.id,
      job.tmdbMovieId,
      job.displayTitle,
      job.kind,
      job.mode,
      status,
      job.targetPreset,
      job.audio?.language ?? null,
      job.audio?.requested ?? null,
      job.redownloadReason ?? null,
      live ? LIVE_CANDIDATES : null,
      downloading ? 'downloading' : null,
      downloading ? job.id : null,
      downloading ? 3 * GIB : 0,
      downloading ? 12 * GIB : null,
    ],
  )
  if (!rowCount) {
    return false
  }
  if (job.kind === 'request') {
    await db.query(
      `insert into cinema.download_job_events (job_id, kind, details, user_id)
       values ($1, 'requested', $2, (select id from auth."user" order by created_at limit 1))`,
      [
        job.id,
        {
          mode:
            job.mode === 'asap'
              ? 'REQUEST_MODE_ASAP'
              : 'REQUEST_MODE_WHEN_READY',
          priority: 'REQUEST_PRIORITY_MEDIUM',
        },
      ],
    )
  }
  if (!live) {
    await db.query(
      `insert into cinema.download_job_events (job_id, kind) values ($1, 'cancelled')`,
      [job.id],
    )
  }
  return true
}

/**
 * Download jobs of each class for the Portal's downloader screens: four cancelled ones for the
 * history, one in a worker slot and one in the queue. Rows go straight into Postgres, since
 * upgrades and re-downloads are only ever queued by sweeps over stored files. Cancelled jobs are
 * never ranked or claimed. The two live jobs point at an address no downloader can reach, so
 * nothing is downloaded.
 */
export async function cinemaJobClasses(ctx: SeedContext): Promise<void> {
  if (!LOOPBACK_HOSTS.has(new URL(ctx.databaseUrl).hostname)) {
    throw new Error('this scenario only writes to a Postgres on this machine')
  }
  await signInSuperAdmin(ctx)

  const db = new pg.Client({ connectionString: ctx.databaseUrl })
  await db.connect()
  try {
    await db.query('begin')
    let added = 0
    for (const job of SEED_JOBS) {
      if (await addJob(db, job)) {
        added += 1
      }
    }
    await db.query('commit')
    ctx.log(
      added > 0
        ? `Added ${added} download jobs`
        : 'The seeded download jobs already exist',
    )
  } finally {
    await db.end()
  }
}
