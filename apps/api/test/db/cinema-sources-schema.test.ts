import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { sql } from 'drizzle-orm'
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

describe('sources table', () => {
  it('defaults a new source to enabled and never checked', async () => {
    const [row] = await database.db
      .insert(cinemaSources)
      .values({
        manifestUrl: 'https://addon.example.com/manifest.json',
        name: 'Example',
      })
      .returning()
    expect(row).toMatchObject({
      enabled: true,
      lastCheckedAt: null,
      lastError: null,
    })
  })

  it('enforces one row per manifest link', async () => {
    const manifestUrl = 'https://dupe.example.com/manifest.json'
    await database.db
      .insert(cinemaSources)
      .values({ manifestUrl, name: 'First' })
    const err = await database.db
      .insert(cinemaSources)
      .values({ manifestUrl, name: 'Second' })
      .then(
        () => undefined,
        (e: unknown) => e,
      )
    const cause = (err as { cause?: { constraint?: string } }).cause
    expect(cause?.constraint).toBe('sources_manifest_url_unique')
  })
})

describe('migrations', () => {
  it('creates the sources table via pnpm db:migrate', async () => {
    const fresh = await createTestDatabase()
    try {
      await execFileAsync('pnpm', ['run', 'db:migrate'], {
        cwd: API_DIR,
        env: { ...process.env, DATABASE_URL: fresh.url },
      })
      const res = await fresh.db.execute<{ column_name: string }>(sql`
        select column_name from information_schema.columns
        where table_schema = 'cinema' and table_name = 'sources'
        order by column_name
      `)
      expect(res.rows.map((r) => r.column_name)).toEqual([
        'created_at',
        'enabled',
        'id',
        'last_checked_at',
        'last_error',
        'manifest_url',
        'name',
        'updated_at',
      ])
    } finally {
      await fresh.drop()
    }
  }, 60_000)
})
