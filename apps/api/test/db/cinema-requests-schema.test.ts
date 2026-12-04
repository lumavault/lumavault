import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const API_DIR = fileURLToPath(new URL('../../', import.meta.url))

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database?.drop()
})

function insertJob(values: Partial<typeof cinemaDownloadJobs.$inferInsert>) {
  return database.db
    .insert(cinemaDownloadJobs)
    .values({ displayTitle: 'Title', priority: 'high', ...values })
    .returning()
}

async function constraintOf(promise: Promise<unknown>): Promise<string> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  return (err as { cause?: { constraint?: string } }).cause?.constraint ?? ''
}

describe('download_jobs table', () => {
  it('defaults a new job to queued with no progress', async () => {
    const [row] = await insertJob({ tmdbMovieId: 100 })
    expect(row).toMatchObject({
      status: 'queued',
      attempts: 0,
      downloadedBytes: 0n,
      candidates: null,
      leaseToken: null,
      mode: 'when_ready',
      raceWinner: null,
      servingFormat: null,
      servingStartedAt: null,
      stalledAt: null,
    })
  })

  it('stores a Play now job that is serving and stalled', async () => {
    const now = new Date()
    const [row] = await insertJob({
      tmdbMovieId: 150,
      mode: 'asap',
      raceWinner: 2,
      servingFormat: 'hls',
      servingStartedAt: now,
      stalledAt: now,
    })
    expect(row).toMatchObject({
      mode: 'asap',
      raceWinner: 2,
      servingFormat: 'hls',
    })
  })

  it('rejects a race winner outside the top 3', async () => {
    expect(
      await constraintOf(insertJob({ tmdbMovieId: 160, raceWinner: 3 })),
    ).toBe('download_jobs_race_winner_range')
  })

  it('requires serving format and start time together', async () => {
    expect(
      await constraintOf(
        insertJob({ tmdbMovieId: 170, servingFormat: 'file' }),
      ),
    ).toBe('download_jobs_serving_set_together')
    expect(
      await constraintOf(
        insertJob({ tmdbMovieId: 170, servingStartedAt: new Date() }),
      ),
    ).toBe('download_jobs_serving_set_together')
  })

  it('rejects a second active job for the same movie', async () => {
    await insertJob({ tmdbMovieId: 200 })
    expect(await constraintOf(insertJob({ tmdbMovieId: 200 }))).toBe(
      'download_jobs_one_active_per_movie',
    )
  })

  it('rejects a second active job for the same episode', async () => {
    const episode = { tmdbSeriesId: 300, seasonNumber: 1, episodeNumber: 2 }
    await insertJob({ ...episode, status: 'downloading' })
    expect(await constraintOf(insertJob(episode))).toBe(
      'download_jobs_one_active_per_episode',
    )
    await insertJob({ ...episode, episodeNumber: 3 })
  })

  it('allows a new job once the earlier one is no longer active', async () => {
    const [first] = await insertJob({ tmdbMovieId: 400 })
    await database.db
      .update(cinemaDownloadJobs)
      .set({ status: 'unavailable' })
      .where(eq(cinemaDownloadJobs.id, first!.id))
    const [second] = await insertJob({ tmdbMovieId: 400 })
    expect(second?.status).toBe('queued')
  })

  it('requires exactly one movie or episode target', async () => {
    expect(
      await constraintOf(
        insertJob({ tmdbMovieId: 500, tmdbSeriesId: 500, seasonNumber: 1 }),
      ),
    ).toBe('download_jobs_exactly_one_target')
    expect(
      await constraintOf(insertJob({ tmdbSeriesId: 500, seasonNumber: 1 })),
    ).toBe('download_jobs_exactly_one_target')
  })
})

describe('requests table', () => {
  it('keeps one request per viewer per job', async () => {
    const [job] = await insertJob({ tmdbMovieId: 600 })
    await database.db.insert(user).values({
      id: 'viewer-1',
      name: 'Viewer',
      email: 'viewer-1@example.com',
      emailVerified: true,
    })
    const request = {
      userId: 'viewer-1',
      jobId: job!.id,
      priority: 'low' as const,
    }
    const [row] = await database.db
      .insert(cinemaRequests)
      .values(request)
      .returning()
    expect(row?.mode).toBe('when_ready')
    expect(
      await constraintOf(database.db.insert(cinemaRequests).values(request)),
    ).toBe('requests_user_job_unique')
  })

  it('stores a Play now request', async () => {
    const [job] = await insertJob({ tmdbMovieId: 700 })
    const [row] = await database.db
      .insert(cinemaRequests)
      .values({
        userId: 'viewer-1',
        jobId: job!.id,
        priority: 'high',
        mode: 'asap',
      })
      .returning()
    expect(row?.mode).toBe('asap')
  })
})

describe('migrations', () => {
  it('creates both tables via pnpm db:migrate', async () => {
    const fresh = await createTestDatabase()
    try {
      await execFileAsync('pnpm', ['run', 'db:migrate'], {
        cwd: API_DIR,
        env: { ...process.env, DATABASE_URL: fresh.url },
      })
      const res = await fresh.db.execute<{ table_name: string }>(sql`
        select table_name from information_schema.tables
        where table_schema = 'cinema' and table_name in ('download_jobs', 'requests')
        order by table_name
      `)
      expect(res.rows.map((r) => r.table_name)).toEqual([
        'download_jobs',
        'requests',
      ])
      const columns = await fresh.db.execute<{ column_name: string }>(sql`
        select column_name from information_schema.columns
        where table_schema = 'cinema' and table_name = 'download_jobs'
          and column_name in ('mode', 'race_winner', 'serving_format', 'serving_started_at', 'stalled_at')
        order by column_name
      `)
      expect(columns.rows.map((r) => r.column_name)).toEqual([
        'mode',
        'race_winner',
        'serving_format',
        'serving_started_at',
        'stalled_at',
      ])
      const modes = await fresh.db.execute<{ mode: string }>(sql`
        select unnest(enum_range(null::cinema.request_mode))::text as mode
      `)
      expect(modes.rows.map((r) => r.mode)).toEqual([
        'when_ready',
        'asap',
        'wait_for_quality',
      ])
    } finally {
      await fresh.drop()
    }
  }, 60_000)
})
