import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { user } from '#/db/schemas/auth.js'
import { cinemaMediaFiles, cinemaMovies } from '#/db/schemas/cinema.js'
import {
  cinemaEvictions,
  cinemaPlaybackEvents,
} from '#/db/schemas/cinema/storage.js'
import { iamInstanceSettings, iamObjectClaims } from '#/db/schemas/iam.js'
import {
  createEmptyTestDatabase,
  createTestDatabase,
  type TestDatabase,
} from '#test/support/db.js'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const API_DIR = fileURLToPath(new URL('../../', import.meta.url))

let database: TestDatabase
let nextTmdbId = 1

beforeAll(async () => {
  database = await createTestDatabase()
})

afterAll(async () => {
  await database?.drop()
})

async function constraintOf(promise: Promise<unknown>): Promise<string> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  return (err as { cause?: { constraint?: string } }).cause?.constraint ?? ''
}

async function createUser(): Promise<string> {
  const id = randomUUID()
  await database.db
    .insert(user)
    .values({ id, name: 'Viewer', email: `${id}@example.com` })
  return id
}

async function createMovie() {
  const [movie] = await database.db
    .insert(cinemaMovies)
    .values({ tmdbId: nextTmdbId++, title: 'Arrival', releaseYear: 2016 })
    .returning()
  return movie!
}

async function createMediaFile(movieId: string) {
  const objectId = `obj-${randomUUID()}`
  await database.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: 1024n })
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({ objectId, filename: 'Arrival.mp4', movieId, container: 'mp4' })
    .returning()
  return file!
}

describe('playback_events table', () => {
  it('keeps the event when its file is deleted', async () => {
    const userId = await createUser()
    const movie = await createMovie()
    const file = await createMediaFile(movie.id)
    const [event] = await database.db
      .insert(cinemaPlaybackEvents)
      .values({
        userId,
        movieId: movie.id,
        mediaFileId: file.id,
        kind: 'offline_download',
      })
      .returning()
    expect(event?.kind).toBe('offline_download')

    await database.db
      .delete(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, file.id))
    const [kept] = await database.db
      .select()
      .from(cinemaPlaybackEvents)
      .where(eq(cinemaPlaybackEvents.id, event!.id))
    expect(kept).toMatchObject({ movieId: movie.id, mediaFileId: null })
  })

  it('requires exactly one movie or episode', async () => {
    const userId = await createUser()
    expect(
      await constraintOf(
        database.db
          .insert(cinemaPlaybackEvents)
          .values({ userId, kind: 'playback' }),
      ),
    ).toBe('playback_events_exactly_one_target')
  })
})

describe('evictions table', () => {
  it('keeps the eviction when its movie leaves the catalog', async () => {
    const movie = await createMovie()
    const [row] = await database.db
      .insert(cinemaEvictions)
      .values({
        movieId: movie.id,
        displayTitle: 'Arrival (2016)',
        sizeBytes: 4096n,
        lastActivityAt: new Date('2026-01-01T00:00:00Z'),
        keepScore: 0,
        factors: [],
      })
      .returning()
    await database.db.delete(cinemaMovies).where(eq(cinemaMovies.id, movie.id))
    const [kept] = await database.db
      .select()
      .from(cinemaEvictions)
      .where(eq(cinemaEvictions.id, row!.id))
    expect(kept).toMatchObject({
      movieId: null,
      displayTitle: 'Arrival (2016)',
      sizeBytes: 4096n,
    })
  })

  it('rejects a negative size', async () => {
    expect(
      await constraintOf(
        database.db.insert(cinemaEvictions).values({
          displayTitle: 'Bad',
          sizeBytes: -1n,
          lastActivityAt: new Date(),
          keepScore: 0,
          factors: [],
        }),
      ),
    ).toBe('evictions_size_bytes_nonnegative')
  })
})

describe('migrations', () => {
  it('creates the cap column and both tables via pnpm db:migrate', async () => {
    const fresh = await createEmptyTestDatabase()
    try {
      await execFileAsync('pnpm', ['run', 'db:migrate'], {
        cwd: API_DIR,
        env: { ...process.env, DATABASE_URL: fresh.url },
      })
      const tables = await fresh.db.execute<{ table_name: string }>(sql`
        select table_name from information_schema.tables
        where table_schema = 'cinema' and table_name in ('evictions', 'playback_events')
        order by table_name
      `)
      expect(tables.rows.map((r) => r.table_name)).toEqual([
        'evictions',
        'playback_events',
      ])
      const [settings] = await fresh.db
        .insert(iamInstanceSettings)
        .values({})
        .returning()
      expect(settings?.storageLimitBytes).toBeNull()
    } finally {
      await fresh.drop()
    }
  }, 60_000)
})
