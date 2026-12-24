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
}

/** One finished job of each class: a Download request, a Play now request, and the two automatic kinds. */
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
]

// The job row, then its log: only a request starts with a requested event, which names the
// viewer who asked. The oldest account, the Super-Admin, stands in for that viewer.
async function addJob(db: pg.Client, job: SeedJob): Promise<void> {
  await db.query(
    `insert into cinema.download_jobs
       (id, tmdb_movie_id, display_title, kind, priority, mode, status, target_preset,
        original_language, audio_language, requested_audio_language, redownload_reason)
     values ($1, $2, $3, $4, 'medium', $5, 'cancelled', $6, 'en', $7, $8, $9)`,
    [
      job.id,
      job.tmdbMovieId,
      job.displayTitle,
      job.kind,
      job.mode,
      job.targetPreset,
      job.audio?.language ?? null,
      job.audio?.requested ?? null,
      job.redownloadReason ?? null,
    ],
  )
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
  await db.query(
    `insert into cinema.download_job_events (job_id, kind) values ($1, 'cancelled')`,
    [job.id],
  )
}

/**
 * A cancelled download job of each class, for the job sheet in the Portal's downloader history.
 * Rows go straight into Postgres, since upgrades and re-downloads are only ever queued by sweeps
 * over stored files. Cancelled jobs are never ranked or claimed, so nothing is downloaded.
 */
export async function cinemaJobClasses(ctx: SeedContext): Promise<void> {
  if (!LOOPBACK_HOSTS.has(new URL(ctx.databaseUrl).hostname)) {
    throw new Error('this scenario only writes to a Postgres on this machine')
  }
  await signInSuperAdmin(ctx)

  const db = new pg.Client({ connectionString: ctx.databaseUrl })
  await db.connect()
  try {
    const { rowCount } = await db.query(
      'select 1 from cinema.download_jobs where id = $1',
      [SEED_JOBS[0]!.id],
    )
    if (rowCount) {
      ctx.log('The seeded download jobs already exist')
      return
    }
    await db.query('begin')
    for (const job of SEED_JOBS) {
      await addJob(db, job)
    }
    await db.query('commit')
    ctx.log(`Added ${SEED_JOBS.length} download jobs`)
  } finally {
    await db.end()
  }
}
