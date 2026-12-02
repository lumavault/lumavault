import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { baselineExistingDatabase } from '#/db/baseline.js'
import { MIGRATIONS_TABLE, type DbSchema } from '#/db/constants.js'
import { migrateAll, MIGRATIONS_DIR } from '#/db/migrate.js'
import * as authSchemaTables from '#/db/schemas/auth.js'
import * as cinemaSchemaTables from '#/db/schemas/cinema.js'
import * as iamSchemaTables from '#/db/schemas/iam.js'
import * as namespaces from '#/db/schemas/namespaces.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import {
  generateDrizzleJson,
  generateMigration,
  pushSchema,
  type DrizzleSnapshotJSON,
} from 'drizzle-kit/api'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const API_DIR = fileURLToPath(new URL('../../', import.meta.url))

const MIGRATED_SCHEMAS = [
  'auth',
  'iam',
  'cinema',
] as const satisfies readonly DbSchema[]

const SCHEMA_MODULES: Record<
  (typeof MIGRATED_SCHEMAS)[number],
  Record<string, unknown>
> = {
  auth: authSchemaTables,
  iam: iamSchemaTables,
  cinema: cinemaSchemaTables,
}

async function listUserTables(
  database: TestDatabase,
  schema: DbSchema,
): Promise<string[]> {
  const res = await database.db.execute<{ table_name: string }>(sql`
    select table_name from information_schema.tables
    where table_schema = ${schema}
      and table_type = 'BASE TABLE'
      and table_name <> ${MIGRATIONS_TABLE}
    order by table_name
  `)
  return res.rows.map((r) => r.table_name)
}

async function migrationCount(
  database: TestDatabase,
  schema: DbSchema,
): Promise<number> {
  const res = await database.db.execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.identifier(schema)}.${sql.identifier(MIGRATIONS_TABLE)}`,
  )
  return res.rows[0]?.n ?? 0
}

describe('per-schema migrations', () => {
  it('reaches the full schema on a fresh database and is a no-op on rerun', async () => {
    const fresh = await createTestDatabase()
    try {
      const migrated = await migrateAll(fresh.pool)
      expect(migrated).toEqual([...MIGRATED_SCHEMAS])

      expect(await listUserTables(fresh, 'auth')).toEqual([
        'account',
        'invitation',
        'member',
        'organization',
        'passkey',
        'session',
        'user',
        'verification',
      ])
      expect(await listUserTables(fresh, 'iam')).toEqual([
        'household_invites',
        'households',
        'instance_settings',
        'object_claims',
        'pairing_requests',
        'upload_reservations',
      ])
      expect(await listUserTables(fresh, 'cinema')).toEqual([
        'episodes',
        'media_files',
        'movies',
        'series',
        'watch_progress',
      ])

      for (const schema of MIGRATED_SCHEMAS) {
        expect(await migrationCount(fresh, schema)).toBe(1)
      }

      // Every declared object in code must already exist identically after migrations.
      const plan = await pushSchema(
        {
          authSchema: namespaces.authSchema,
          iamSchema: namespaces.iamSchema,
          cinemaSchema: namespaces.cinemaSchema,
          ...authSchemaTables,
          ...iamSchemaTables,
          ...cinemaSchemaTables,
        },
        fresh.db,
        [...MIGRATED_SCHEMAS],
      )
      const nonTrackingStatements = plan.statementsToExecute.filter(
        (stmt) => !stmt.includes(MIGRATIONS_TABLE),
      )
      expect(nonTrackingStatements).toEqual([])

      // A second migrateAll run (for example an API restart) changes nothing.
      await migrateAll(fresh.pool)
      for (const schema of MIGRATED_SCHEMAS) {
        expect(await migrationCount(fresh, schema)).toBe(1)
      }
    } finally {
      await fresh.drop()
    }
  }, 30_000)

  it('has up-to-date snapshots so generating with no table changes produces nothing', async () => {
    for (const schema of MIGRATED_SCHEMAS) {
      const metaDir = join(MIGRATIONS_DIR, schema, 'meta')
      const journal = JSON.parse(
        await readFile(join(metaDir, '_journal.json'), 'utf8'),
      ) as { entries: Array<{ idx: number }> }
      const lastEntry = journal.entries.at(-1)
      expect(lastEntry).toBeDefined()
      const snapshotName = `${String(lastEntry!.idx).padStart(4, '0')}_snapshot.json`
      const prev = JSON.parse(
        await readFile(join(metaDir, snapshotName), 'utf8'),
      ) as DrizzleSnapshotJSON
      const cur = generateDrizzleJson(SCHEMA_MODULES[schema], prev.id, [schema])
      const statements = await generateMigration(prev, cur)
      expect(statements, `${schema} schema has unmigrated changes`).toEqual([])
    }
  })

  it('keeps each baseline isolated to its own schema plus cross-schema foreign keys', async () => {
    const ownedDdlPattern =
      /^(?:CREATE TABLE|CREATE TYPE|CREATE (?:UNIQUE )?INDEX|ALTER TABLE)\s+(?:(?:"[^"]+"\s+ON\s+)?)"([^"]+)"\./i

    for (const schema of MIGRATED_SCHEMAS) {
      const sqlText = await readFile(
        join(MIGRATIONS_DIR, schema, '0000_baseline.sql'),
        'utf8',
      )
      const statements = sqlText
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean)
      expect(statements.length).toBeGreaterThan(0)
      for (const stmt of statements) {
        const match = ownedDdlPattern.exec(stmt)
        expect(match?.[1], `unexpected DDL in ${schema}: ${stmt}`).toBe(schema)
      }
    }

    const iamSql = await readFile(
      join(MIGRATIONS_DIR, 'iam', '0000_baseline.sql'),
      'utf8',
    )
    expect(iamSql).toContain('REFERENCES "auth"."user"("id")')
    expect(iamSql).toContain('REFERENCES "auth"."organization"("id")')

    const cinemaSql = await readFile(
      join(MIGRATIONS_DIR, 'cinema', '0000_baseline.sql'),
      'utf8',
    )
    expect(cinemaSql).toContain('REFERENCES "auth"."user"("id")')
    expect(cinemaSql).toContain('REFERENCES "iam"."object_claims"("object_id")')
  })

  it('serializes concurrent API processes migrating a fresh database together', async () => {
    const fresh = await createTestDatabase()
    try {
      const env = { ...process.env, DATABASE_URL: fresh.url }
      await Promise.all(
        Array.from({ length: 3 }, () =>
          execFileAsync('pnpm', ['run', 'db:migrate'], { cwd: API_DIR, env }),
        ),
      )

      for (const schema of MIGRATED_SCHEMAS) {
        expect(await migrationCount(fresh, schema)).toBe(1)
      }
      expect(await listUserTables(fresh, 'iam')).toContain('households')
      expect(await listUserTables(fresh, 'cinema')).toContain('movies')
    } finally {
      await fresh.drop()
    }
  }, 60_000)
})

describe('baselineExistingDatabase', () => {
  it('transitions a db:push database to migrations without losing data', async () => {
    const legacy = await createTestDatabase()
    try {
      await pushAllSchemas(legacy)

      const now = new Date()
      await legacy.db.insert(authSchemaTables.user).values({
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
      })
      await legacy.db.insert(authSchemaTables.organization).values({
        id: 'org1',
        name: 'Home',
        slug: 'home',
        createdAt: now,
      })
      await legacy.db.insert(iamSchemaTables.iamHouseholds).values({
        householdId: 'org1',
        storageCapBytes: 1024n,
      })
      await legacy.db.insert(cinemaSchemaTables.cinemaMovies).values({
        tmdbId: 603,
        title: 'The Matrix',
      })

      // Starting the API without baselining fails cleanly and points to db:baseline.
      await expect(migrateAll(legacy.pool)).rejects.toThrow(/db:baseline/)

      // Baselining via CLI succeeds even after a failed migrateAll created an empty tracking table.
      const { stdout } = await execFileAsync('pnpm', ['run', 'db:baseline'], {
        cwd: API_DIR,
        env: { ...process.env, DATABASE_URL: legacy.url },
      })
      expect(stdout).toContain('stamped=[auth, iam, cinema]')

      // Running baseline again is a no-op.
      const second = await baselineExistingDatabase(legacy.pool)
      expect(second).toEqual({
        baselined: [],
        alreadyBaselined: [...MIGRATED_SCHEMAS],
        skippedEmpty: [],
      })

      // Subsequent migrateAll succeeds and leaves all existing rows intact.
      await migrateAll(legacy.pool)
      const users = await legacy.db.select().from(authSchemaTables.user)
      const movies = await legacy.db
        .select()
        .from(cinemaSchemaTables.cinemaMovies)
      expect(users.map((u) => u.email)).toEqual(['ada@example.com'])
      expect(movies.map((m) => m.title)).toEqual(['The Matrix'])
    } finally {
      await legacy.drop()
    }
  }, 60_000)

  it('stamps existing schemas and lets migrateAll create schemas that have no tables yet', async () => {
    const partial = await createTestDatabase()
    try {
      const push = await pushSchema(
        {
          authSchema: namespaces.authSchema,
          iamSchema: namespaces.iamSchema,
          ...authSchemaTables,
          ...iamSchemaTables,
        },
        partial.db,
        ['auth', 'iam'],
      )
      await push.apply()
      // Mirror deploy/postgres/init.sql creating an empty cinema schema ahead of time.
      await partial.db.execute(sql`create schema if not exists cinema`)

      const result = await baselineExistingDatabase(partial.pool)
      expect(result).toEqual({
        baselined: ['auth', 'iam'],
        alreadyBaselined: [],
        skippedEmpty: ['cinema'],
      })

      await migrateAll(partial.pool)
      expect(await listUserTables(partial, 'cinema')).toContain('movies')
      for (const schema of MIGRATED_SCHEMAS) {
        expect(await migrationCount(partial, schema)).toBe(1)
      }
    } finally {
      await partial.drop()
    }
  }, 30_000)

  it('refuses to stamp when an existing schema is missing columns from the baseline', async () => {
    const drifted = await createTestDatabase()
    try {
      await pushAllSchemas(drifted)
      await drifted.db.execute(
        sql`alter table cinema.movies drop column poster_synced_path`,
      )

      await expect(baselineExistingDatabase(drifted.pool)).rejects.toThrow(
        /missing column cinema\.movies\.poster_synced_path/,
      )

      // Nothing was stamped on any schema because verification happens before writing.
      for (const schema of MIGRATED_SCHEMAS) {
        const reg = await drifted.db.execute<{ rel: string | null }>(
          sql`select to_regclass(${`"${schema}"."${MIGRATIONS_TABLE}"`}) as rel`,
        )
        expect(reg.rows[0]?.rel).toBeNull()
      }
    } finally {
      await drifted.drop()
    }
  }, 30_000)
})
