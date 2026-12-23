import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { baselineExistingDatabase } from '#/db/baseline.js'
import { MIGRATIONS_TABLE, type DbSchema } from '#/db/constants.js'
import { loadSchemaModules } from '#/db/index.js'
import { migrateAll, MIGRATIONS_DIR } from '#/db/migrate.js'
import * as authSchemaTables from '#/db/schemas/auth.js'
import * as cinemaSchemaTables from '#/db/schemas/cinema.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import * as iamSchemaTables from '#/db/schemas/iam.js'
import { createEmptyTestDatabase, type TestDatabase } from '#test/support/db.js'
import {
  generateDrizzleJson,
  generateMigration,
  pushSchema,
  type DrizzleSnapshotJSON,
} from 'drizzle-kit/api'
import { eq, is, sql } from 'drizzle-orm'
import {
  getTableConfig,
  isPgEnum,
  PgSchema,
  PgTable,
} from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const API_DIR = fileURLToPath(new URL('../../', import.meta.url))

const MIGRATED_SCHEMAS = [
  'auth',
  'iam',
  'cinema',
] as const satisfies readonly DbSchema[]

// Tables declared in code for one schema, so new tables need no edits here.
function declaredTables(
  modules: Record<string, unknown>,
  schema: DbSchema,
): string[] {
  return Object.values(modules)
    .filter((value): value is PgTable => is(value, PgTable))
    .map((table) => getTableConfig(table))
    .filter((config) => config.schema === schema)
    .map((config) => config.name)
    .sort()
}

// Schema exports that belong to the given Postgres schemas. Drizzle's schema filter does not
// cover enums or schema declarations, so other schemas' objects are left out here. Snapshots
// leave out schema declarations because db:generate reads table files only.
async function loadModulesFor(
  schemas: readonly DbSchema[],
  { withSchemas = true } = {},
): Promise<Record<string, unknown>> {
  const owned = new Set<string>(schemas)
  return Object.fromEntries(
    Object.entries(await loadSchemaModules()).filter(([, value]) => {
      if (is(value, PgTable))
        return owned.has(getTableConfig(value).schema ?? '')
      if (isPgEnum(value)) return owned.has(value.schema ?? '')
      if (is(value, PgSchema)) return withSchemas && owned.has(value.schemaName)
      return false
    }),
  )
}

async function journalLength(schema: DbSchema): Promise<number> {
  const journal = JSON.parse(
    await readFile(
      join(MIGRATIONS_DIR, schema, 'meta', '_journal.json'),
      'utf8',
    ),
  ) as { entries: unknown[] }
  return journal.entries.length
}

async function expectAllMigrationsRecorded(
  database: TestDatabase,
): Promise<void> {
  for (const schema of MIGRATED_SCHEMAS) {
    expect(await migrationCount(database, schema), schema).toBe(
      await journalLength(schema),
    )
  }
}

// Recreates a database made by db:push before migrations existed: the baseline tables of each
// schema, with nothing recorded as migrated. Later migrations must still apply on top of it.
async function applyBaselines(
  database: TestDatabase,
  schemas: readonly DbSchema[] = MIGRATED_SCHEMAS,
): Promise<void> {
  for (const schema of schemas) {
    await database.db.execute(
      sql`create schema if not exists ${sql.identifier(schema)}`,
    )
    const text = await readFile(
      join(MIGRATIONS_DIR, schema, '0000_baseline.sql'),
      'utf8',
    )
    for (const stmt of text.split('--> statement-breakpoint')) {
      if (stmt.trim()) await database.db.execute(sql.raw(stmt))
    }
  }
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
  return res.rows.map((r) => r.table_name).sort()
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

async function writeSchemaMigrations(
  migrationsDir: string,
  schema: DbSchema,
  entries: ReadonlyArray<{ tag: string; when: number; sql: string }>,
): Promise<void> {
  const schemaDir = join(migrationsDir, schema)
  const metaDir = join(schemaDir, 'meta')
  await rm(schemaDir, { recursive: true, force: true })
  await mkdir(metaDir, { recursive: true })
  await writeFile(
    join(metaDir, '_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'postgresql',
      entries: entries.map((entry, idx) => ({
        idx,
        version: '7',
        when: entry.when,
        tag: entry.tag,
        breakpoints: true,
      })),
    }),
  )
  for (const entry of entries) {
    await writeFile(join(schemaDir, `${entry.tag}.sql`), entry.sql)
  }
}

describe('per-schema migrations', () => {
  it('reaches the full schema on a fresh database and is a no-op on rerun', async () => {
    const fresh = await createEmptyTestDatabase()
    try {
      const migrated = await migrateAll(fresh.pool)
      expect(migrated).toEqual([...MIGRATED_SCHEMAS])

      const modules = await loadModulesFor(MIGRATED_SCHEMAS)
      expect(await listUserTables(fresh, 'auth')).toContain('user')
      for (const schema of MIGRATED_SCHEMAS) {
        expect(await listUserTables(fresh, schema), schema).toEqual(
          declaredTables(modules, schema),
        )
      }
      await expectAllMigrationsRecorded(fresh)

      // Every declared object in code must already exist identically after migrations.
      const plan = await pushSchema(modules, fresh.db, [...MIGRATED_SCHEMAS])
      const nonTrackingStatements = plan.statementsToExecute.filter(
        (stmt) => !stmt.includes(MIGRATIONS_TABLE),
      )
      expect(nonTrackingStatements).toEqual([])

      // A second migrateAll run (for example an API restart) changes nothing.
      await migrateAll(fresh.pool)
      await expectAllMigrationsRecorded(fresh)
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
      const cur = generateDrizzleJson(
        await loadModulesFor([schema], { withSchemas: false }),
        prev.id,
        [schema],
      )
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
    const fresh = await createEmptyTestDatabase()
    try {
      const env = { ...process.env, DATABASE_URL: fresh.url }
      await Promise.all(
        Array.from({ length: 3 }, () =>
          execFileAsync('pnpm', ['run', 'db:migrate'], { cwd: API_DIR, env }),
        ),
      )

      await expectAllMigrationsRecorded(fresh)
      expect(await listUserTables(fresh, 'iam')).toContain('households')
      expect(await listUserTables(fresh, 'cinema')).toContain('movies')
    } finally {
      await fresh.drop()
    }
  }, 60_000)

  it('skips rebased migrations with identical SQL even when the journal timestamp moves forward', async () => {
    const fresh = await createEmptyTestDatabase()
    const migrationsDir = await mkdtemp(join(tmpdir(), 'lv-migrations-'))
    const baselineSql =
      'CREATE TABLE "photos"."items" ("id" integer PRIMARY KEY);'
    const featureSql =
      'CREATE TABLE "photos"."tags" ("id" integer PRIMARY KEY);'
    const otherSql =
      'CREATE TABLE "photos"."albums" ("id" integer PRIMARY KEY);'
    try {
      await writeSchemaMigrations(migrationsDir, 'photos', [
        { tag: '0000_baseline', when: 1000, sql: baselineSql },
        { tag: '0001_feature', when: 2000, sql: featureSql },
      ])
      await migrateAll(fresh.pool, { migrationsDir })
      await fresh.db.execute(sql`insert into photos.tags (id) values (42)`)

      // Rebase moves 0001_feature behind 0001_other with a newer timestamp and identical SQL.
      await writeSchemaMigrations(migrationsDir, 'photos', [
        { tag: '0000_baseline', when: 1000, sql: baselineSql },
        { tag: '0001_other', when: 3000, sql: otherSql },
        { tag: '0002_feature', when: 4000, sql: featureSql },
      ])
      await migrateAll(fresh.pool, { migrationsDir })

      expect(await listUserTables(fresh, 'photos')).toEqual([
        'albums',
        'items',
        'tags',
      ])
      expect(await migrationCount(fresh, 'photos')).toBe(3)
      const existing = await fresh.db.execute<{ id: number }>(
        sql`select id from photos.tags`,
      )
      expect(existing.rows).toEqual([{ id: 42 }])
    } finally {
      await rm(migrationsDir, { recursive: true, force: true })
      await fresh.drop()
    }
  }, 30_000)

  it('applies unrecorded migrations even when a later timestamp was already applied from another branch', async () => {
    const fresh = await createEmptyTestDatabase()
    const migrationsDir = await mkdtemp(join(tmpdir(), 'lv-migrations-'))
    const baselineSql =
      'CREATE TABLE "photos"."items" ("id" integer PRIMARY KEY);'
    const worktreeSql =
      'CREATE TABLE "photos"."from_worktree" ("id" integer PRIMARY KEY);'
    const mainSql =
      'CREATE TABLE "photos"."from_main" ("id" integer PRIMARY KEY);'
    try {
      await writeSchemaMigrations(migrationsDir, 'photos', [
        { tag: '0000_baseline', when: 1000, sql: baselineSql },
        { tag: '0001_worktree', when: 5000, sql: worktreeSql },
      ])
      await migrateAll(fresh.pool, { migrationsDir })

      // Switching back to a branch whose new migration has an older timestamp must still apply it.
      await writeSchemaMigrations(migrationsDir, 'photos', [
        { tag: '0000_baseline', when: 1000, sql: baselineSql },
        { tag: '0001_main', when: 3000, sql: mainSql },
      ])
      await migrateAll(fresh.pool, { migrationsDir })

      expect(await listUserTables(fresh, 'photos')).toEqual([
        'from_main',
        'from_worktree',
        'items',
      ])
      expect(await migrationCount(fresh, 'photos')).toBe(3)
    } finally {
      await rm(migrationsDir, { recursive: true, force: true })
      await fresh.drop()
    }
  }, 30_000)

  it('runs beforeApply once before the first pending migration, and not when none is pending', async () => {
    const fresh = await createEmptyTestDatabase()
    const migrationsDir = await mkdtemp(join(tmpdir(), 'lv-migrations-'))
    const tablesSeen: string[][] = []
    const beforeApply = async () => {
      tablesSeen.push(await listUserTables(fresh, 'photos'))
    }
    const items = 'CREATE TABLE "photos"."items" ("id" integer PRIMARY KEY);'
    try {
      await writeSchemaMigrations(migrationsDir, 'photos', [
        { tag: '0000_baseline', when: 1000, sql: items },
      ])
      await migrateAll(fresh.pool, { migrationsDir, beforeApply })
      expect(tablesSeen).toEqual([[]])

      await migrateAll(fresh.pool, { migrationsDir, beforeApply })
      expect(tablesSeen).toHaveLength(1)

      await writeSchemaMigrations(migrationsDir, 'photos', [
        { tag: '0000_baseline', when: 1000, sql: items },
        {
          tag: '0001_tags',
          when: 2000,
          sql: 'CREATE TABLE "photos"."tags" ("id" integer PRIMARY KEY);',
        },
      ])
      await migrateAll(fresh.pool, { migrationsDir, beforeApply })
      expect(tablesSeen).toEqual([[], ['items']])
      expect(await listUserTables(fresh, 'photos')).toEqual(['items', 'tags'])
    } finally {
      await rm(migrationsDir, { recursive: true, force: true })
      await fresh.drop()
    }
  }, 30_000)

  it('applies nothing when beforeApply fails', async () => {
    const fresh = await createEmptyTestDatabase()
    const migrationsDir = await mkdtemp(join(tmpdir(), 'lv-migrations-'))
    try {
      await writeSchemaMigrations(migrationsDir, 'photos', [
        {
          tag: '0000_baseline',
          when: 1000,
          sql: 'CREATE TABLE "photos"."items" ("id" integer PRIMARY KEY);',
        },
      ])
      await expect(
        migrateAll(fresh.pool, {
          migrationsDir,
          beforeApply: () => Promise.reject(new Error('dump failed')),
        }),
      ).rejects.toThrow('dump failed')
      expect(await listUserTables(fresh, 'photos')).toEqual([])
    } finally {
      await rm(migrationsDir, { recursive: true, force: true })
      await fresh.drop()
    }
  }, 30_000)

  it('rolls back the entire pending batch when a later migration fails', async () => {
    const fresh = await createEmptyTestDatabase()
    const migrationsDir = await mkdtemp(join(tmpdir(), 'lv-migrations-'))
    try {
      await writeSchemaMigrations(migrationsDir, 'photos', [
        {
          tag: '0000_good',
          when: 1000,
          sql: 'CREATE TABLE "photos"."items" ("id" integer PRIMARY KEY);',
        },
        {
          tag: '0001_broken',
          when: 2000,
          sql: 'CREATE TABLE "photos"."items" ("id" integer PRIMARY KEY);',
        },
      ])

      await expect(migrateAll(fresh.pool, { migrationsDir })).rejects.toThrow()
      expect(await listUserTables(fresh, 'photos')).toEqual([])
      expect(await migrationCount(fresh, 'photos')).toBe(0)
    } finally {
      await rm(migrationsDir, { recursive: true, force: true })
      await fresh.drop()
    }
  }, 30_000)
})

// Migrates a fresh database up to, but not including, one schema's migration, so tests can seed
// data in the old shape before the real migrations run.
async function migrateBefore(
  database: TestDatabase,
  schema: DbSchema,
  tag: string,
): Promise<void> {
  const migrationsDir = await mkdtemp(join(tmpdir(), 'lv-migrations-'))
  try {
    await cp(MIGRATIONS_DIR, migrationsDir, { recursive: true })
    const journalPath = join(migrationsDir, schema, 'meta', '_journal.json')
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      entries: Array<{ tag: string }>
    }
    const cut = journal.entries.findIndex((e) => e.tag === tag)
    expect(cut).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, cut)
    await writeFile(journalPath, JSON.stringify(journal))
    await migrateAll(database.pool, { migrationsDir })
  } finally {
    await rm(migrationsDir, { recursive: true, force: true })
  }
}

describe('instance storage limit migration', () => {
  it('moves the Cinema cap to shared library caps and raises caps below what they hold', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'iam', '0003_instance_storage_limit')
      await legacy.db.insert(authSchemaTables.user).values({
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
      })
      for (const id of ['full', 'roomy']) {
        await legacy.db.insert(authSchemaTables.organization).values({
          id,
          name: id,
          slug: id,
          createdAt: new Date(),
        })
      }
      await legacy.db.insert(iamSchemaTables.iamHouseholds).values([
        {
          householdId: 'full',
          storageCapBytes: 100n,
          usedBytes: 90n,
          reservedBytes: 30n,
        },
        { householdId: 'roomy', storageCapBytes: 500n, usedBytes: 10n },
      ])
      await legacy.db.execute(
        sql`insert into iam.instance_settings (id, cinema_library_cap_bytes) values (1, 500)`,
      )
      await legacy.db.insert(iamSchemaTables.iamObjectClaims).values([
        { objectId: 'a', app: 'cinema', bytes: 600n },
        { objectId: 'b', app: 'cinema', bytes: 900n, releasedAt: new Date() },
      ])
      await legacy.db.insert(iamSchemaTables.iamUploadReservations).values({
        userId: 'u1',
        app: 'cinema',
        bytes: 50n,
        expiresAt: new Date(Date.now() + 60_000),
      })

      await migrateAll(legacy.pool)

      const caps = await legacy.db
        .select()
        .from(iamSchemaTables.iamSharedLibraryCaps)
      expect(caps.map((c) => [c.app, c.capBytes])).toEqual([['cinema', 650n]])
      const households = await legacy.db
        .select()
        .from(iamSchemaTables.iamHouseholds)
        .orderBy(iamSchemaTables.iamHouseholds.householdId)
      expect(households.map((h) => [h.householdId, h.storageCapBytes])).toEqual(
        [
          ['full', 120n],
          ['roomy', 500n],
        ],
      )
      const [settings] = await legacy.db
        .select()
        .from(iamSchemaTables.iamInstanceSettings)
      expect(settings?.storageLimitBytes).toBeNull()
    } finally {
      await legacy.drop()
    }
  }, 30_000)

  it('leaves Cinema with no cap when it had none', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'iam', '0003_instance_storage_limit')
      await legacy.db.execute(
        sql`insert into iam.instance_settings (id) values (1)`,
      )
      await migrateAll(legacy.pool)
      expect(
        await legacy.db.select().from(iamSchemaTables.iamSharedLibraryCaps),
      ).toEqual([])
    } finally {
      await legacy.drop()
    }
  }, 30_000)
})

describe('My List TMDB ID migration', () => {
  it('keeps every save with its kind, TMDB ID and added time', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'cinema', '0027_my_list_tmdb_id')
      await legacy.db.insert(authSchemaTables.user).values({
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
      })
      // Raw SQL because these rows are in the shape before the migration.
      await legacy.db.execute(sql`
        insert into cinema.movies (id, tmdb_id, title)
        values ('00000000-0000-4000-8000-000000000001', 603, 'The Matrix')
      `)
      await legacy.db.execute(sql`
        insert into cinema.series (id, tmdb_id, title)
        values ('00000000-0000-4000-8000-000000000002', 1396, 'Breaking Bad')
      `)
      await legacy.db.execute(sql`
        insert into cinema.my_list (user_id, movie_id, added_at)
        values ('u1', '00000000-0000-4000-8000-000000000001', '2026-01-01T00:00:00Z')
      `)
      await legacy.db.execute(sql`
        insert into cinema.my_list (user_id, series_id, added_at)
        values ('u1', '00000000-0000-4000-8000-000000000002', '2026-02-01T00:00:00Z')
      `)

      await migrateAll(legacy.pool)

      const rows = await legacy.db
        .select({
          kind: cinemaMyList.kind,
          tmdbId: cinemaMyList.tmdbId,
          addedAt: cinemaMyList.addedAt,
        })
        .from(cinemaMyList)
        .orderBy(cinemaMyList.addedAt)
      expect(rows).toEqual([
        {
          kind: 'movie',
          tmdbId: 603,
          addedAt: new Date('2026-01-01T00:00:00Z'),
        },
        {
          kind: 'series',
          tmdbId: 1396,
          addedAt: new Date('2026-02-01T00:00:00Z'),
        },
      ])
    } finally {
      await legacy.drop()
    }
  }, 30_000)
})

describe('video variants migration', () => {
  it('moves each HLS video object into a variant row of its media file', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'cinema', '0028_video_variants')
      await legacy.db.insert(iamSchemaTables.iamObjectClaims).values(
        ['mp4-a', 'hls-a', 'mp4-b'].map((objectId) => ({
          objectId,
          app: 'cinema' as const,
          bytes: 10n,
        })),
      )
      await legacy.db.execute(sql`
        insert into cinema.media_files (object_id, hls_video_object_id, filename, container, added_at)
        values ('mp4-a', 'hls-a', 'a.mp4', 'mp4', '2026-01-02T00:00:00Z'),
          ('mp4-b', null, 'b.mp4', 'mp4', '2026-01-03T00:00:00Z')
      `)

      await migrateAll(legacy.pool)

      const variants = await legacy.db
        .select({
          file: cinemaSchemaTables.cinemaMediaFiles,
          variant: cinemaSchemaTables.cinemaVideoVariants,
        })
        .from(cinemaSchemaTables.cinemaVideoVariants)
        .innerJoin(
          cinemaSchemaTables.cinemaMediaFiles,
          eq(
            cinemaSchemaTables.cinemaMediaFiles.id,
            cinemaSchemaTables.cinemaVideoVariants.mediaFileId,
          ),
        )
      expect(
        variants.map((v) => [
          v.file.objectId,
          v.variant.objectId,
          v.variant.createdAt.toISOString(),
        ]),
      ).toEqual([['mp4-a', 'hls-a', '2026-01-02T00:00:00.000Z']])
    } finally {
      await legacy.drop()
    }
  }, 30_000)
})

describe('Wait for quality removal migration', () => {
  it('turns Wait for quality requests, jobs and events into Download', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'cinema', '0043_drop_wait_for_quality')
      await legacy.db.insert(authSchemaTables.user).values({
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
      })
      // Raw SQL because wait_for_quality is no longer a mode the schema knows.
      await legacy.db.execute(sql`
        insert into cinema.download_jobs
          (id, tmdb_movie_id, display_title, priority, status, mode, candidates, attempts,
           race_winner, lease_token, lease_expires_at, serving_started_at)
        values
          ('00000000-0000-4000-8000-000000000001', 1, 'Queued', 'high', 'queued',
           'wait_for_quality', '[{"x":1}]', 1, 0, null, null, null),
          ('00000000-0000-4000-8000-000000000002', 2, 'Downloading', 'high', 'downloading',
           'wait_for_quality', '[{"x":1}]', 1, 1, gen_random_uuid(), now(), now()),
          ('00000000-0000-4000-8000-000000000003', 3, 'Ready', 'high', 'ready',
           'wait_for_quality', '[{"x":1}]', 0, 0, null, null, now()),
          ('00000000-0000-4000-8000-000000000004', 4, 'Play now', 'high', 'queued',
           'asap', '[{"x":1}]', 0, null, null, null, null)
      `)
      await legacy.db.execute(sql`
        insert into cinema.requests (user_id, job_id, priority, mode)
        values ('u1', '00000000-0000-4000-8000-000000000001', 'high', 'wait_for_quality')
      `)
      await legacy.db.execute(sql`
        insert into cinema.download_job_events (job_id, kind, details)
        values ('00000000-0000-4000-8000-000000000001', 'requested',
          '{"mode":"REQUEST_MODE_WAIT_FOR_QUALITY","priority":"REQUEST_PRIORITY_HIGH"}')
      `)

      await migrateAll(legacy.pool)

      const jobs = await legacy.db.execute(sql`
        select display_title, mode, status, candidates, attempts, race_winner,
          lease_token is null as unleased, serving_started_at is null as unserved
        from cinema.download_jobs order by tmdb_movie_id
      `)
      expect(jobs.rows).toEqual([
        {
          display_title: 'Queued',
          mode: 'when_ready',
          status: 'queued',
          candidates: null,
          attempts: 0,
          race_winner: null,
          unleased: true,
          unserved: true,
        },
        {
          display_title: 'Downloading',
          mode: 'when_ready',
          status: 'queued',
          candidates: [{ x: 1 }],
          attempts: 1,
          race_winner: null,
          unleased: true,
          unserved: true,
        },
        {
          display_title: 'Ready',
          mode: 'when_ready',
          status: 'ready',
          candidates: [{ x: 1 }],
          attempts: 0,
          race_winner: 0,
          unleased: true,
          unserved: false,
        },
        {
          display_title: 'Play now',
          mode: 'asap',
          status: 'queued',
          candidates: [{ x: 1 }],
          attempts: 0,
          race_winner: null,
          unleased: true,
          unserved: true,
        },
      ])
      const requests = await legacy.db.execute(
        sql`select mode from cinema.requests`,
      )
      expect(requests.rows).toEqual([{ mode: 'when_ready' }])
      const events = await legacy.db.execute(
        sql`select details from cinema.download_job_events`,
      )
      expect(events.rows).toEqual([
        {
          details: {
            mode: 'REQUEST_MODE_WHEN_READY',
            priority: 'REQUEST_PRIORITY_HIGH',
          },
        },
      ])
    } finally {
      await legacy.drop()
    }
  }, 30_000)
})

describe('video layout re-read migration', () => {
  it('deletes only video layouts saved without a frame rate', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(
        legacy,
        'cinema',
        '0049_reread_video_layouts_without_frame_rate',
      )
      const layouts = [
        { objectId: 'video-old', videoRange: 'pq' as const, frameRate: null },
        { objectId: 'video-new', videoRange: 'pq' as const, frameRate: 24 },
        { objectId: 'audio', videoRange: null, frameRate: null },
      ]
      await legacy.db.insert(iamSchemaTables.iamObjectClaims).values(
        layouts.map(({ objectId }) => ({
          objectId,
          app: 'cinema' as const,
          bytes: 10n,
        })),
      )
      await legacy.db
        .insert(cinemaSchemaTables.cinemaObjectLayouts)
        .values(
          layouts.map((layout) => ({ ...layout, sizeBytes: 10, fragments: [] })),
        )

      await migrateAll(legacy.pool)

      const kept = await legacy.db
        .select({ objectId: cinemaSchemaTables.cinemaObjectLayouts.objectId })
        .from(cinemaSchemaTables.cinemaObjectLayouts)
      expect(kept.map((row) => row.objectId).sort()).toEqual([
        'audio',
        'video-new',
      ])
    } finally {
      await legacy.drop()
    }
  }, 30_000)
})

describe('HDR copies migration', () => {
  it('clears the failed copy kinds of every file', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'cinema', '0050_hdr_copies_on')
      const files = cinemaSchemaTables.cinemaMediaFiles
      await legacy.db.insert(iamSchemaTables.iamObjectClaims).values(
        ['failed', 'fine'].map((objectId) => ({
          objectId,
          app: 'cinema' as const,
          bytes: 10n,
        })),
      )
      await legacy.db.insert(files).values([
        {
          objectId: 'failed',
          filename: 'failed.mp4',
          container: 'mp4',
          failedCopyKinds: ['h264_480p'],
        },
        { objectId: 'fine', filename: 'fine.mp4', container: 'mp4' },
      ])

      await migrateAll(legacy.pool)

      const kinds = await legacy.db
        .select({ failed: files.failedCopyKinds })
        .from(files)
      expect(kinds).toEqual([{ failed: [] }, { failed: [] }])
    } finally {
      await legacy.drop()
    }
  }, 30_000)
})

describe('baselineExistingDatabase', () => {
  it('transitions a db:push database to migrations without losing data', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await applyBaselines(legacy)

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
      // Raw SQL because the baseline movies table predates later columns.
      await legacy.db.execute(
        sql`insert into cinema.movies (tmdb_id, title) values (603, 'The Matrix')`,
      )

      // Starting the API without baselining fails cleanly and points to db:baseline.
      await expect(migrateAll(legacy.pool)).rejects.toThrow(/db:baseline/)

      // Baselining via CLI succeeds even after a failed migrateAll created an empty tracking table.
      const { stdout } = await execFileAsync('pnpm', ['run', 'db:baseline'], {
        cwd: API_DIR,
        env: { ...process.env, DATABASE_URL: legacy.url },
      })
      expect(stdout).toContain('"stamped":["auth","iam","cinema"]')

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
    const partial = await createEmptyTestDatabase()
    try {
      await applyBaselines(partial, ['auth', 'iam'])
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
      await expectAllMigrationsRecorded(partial)
    } finally {
      await partial.drop()
    }
  }, 30_000)

  it('refuses to stamp when an existing schema is missing columns from the baseline', async () => {
    const drifted = await createEmptyTestDatabase()
    try {
      await applyBaselines(drifted)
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
