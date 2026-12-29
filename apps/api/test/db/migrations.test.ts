import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { MIGRATIONS_TABLE, type DbSchema } from '#/db/constants.js'
import { loadSchemaModules } from '#/db/index.js'
import { migrateAll, MIGRATIONS_DIR } from '#/db/migrate.js'
import * as cinemaSchemaTables from '#/db/schemas/cinema.js'
import * as iamSchemaTables from '#/db/schemas/iam.js'
import { createEmptyTestDatabase, type TestDatabase } from '#test/support/db.js'
import {
  generateDrizzleJson,
  generateMigration,
  pushSchema,
  type DrizzleSnapshotJSON,
} from 'drizzle-kit/api'
import { is, sql } from 'drizzle-orm'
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
      await legacy.db.insert(cinemaSchemaTables.cinemaObjectLayouts).values(
        layouts.map((layout) => ({
          ...layout,
          sizeBytes: 10,
          fragments: [],
        })),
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
      await migrateBefore(legacy, 'cinema', '0051_hdr_copies_on')
      const files = cinemaSchemaTables.cinemaMediaFiles
      // Raw SQL, since Drizzle would name columns that later migrations add.
      await legacy.pool.query(
        `insert into cinema.media_files
           (filename, container, failed_copy_kinds, pending_copy_kinds)
         values ('failed.mp4', 'mp4', '{h264_480p}', '{}'),
                ('fine.mp4', 'mp4', '{}', '{}')`,
      )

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

describe('backfill reason migration', () => {
  it('gives every file the old-rule sweep touched its reason', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'cinema', '0054_media_file_backfill_reason')
      await legacy.pool.query(
        `insert into cinema.media_files
           (filename, container, backfill_state, failed_copy_kinds, pending_copy_kinds)
         values ('done.mp4', 'mp4', 'done', '{}', '{}'),
                ('new.mp4', 'mp4', null, '{}', '{}')`,
      )

      await migrateAll(legacy.pool)

      const files = cinemaSchemaTables.cinemaMediaFiles
      const rows = await legacy.db
        .select({ filename: files.filename, reason: files.backfillReason })
        .from(files)
        .orderBy(files.filename)
      expect(rows).toEqual([
        { filename: 'done.mp4', reason: 'old_rule' },
        { filename: 'new.mp4', reason: null },
      ])
    } finally {
      await legacy.drop()
    }
  }, 30_000)
})

describe('whole MP4 columns migration', () => {
  const TAG = '0056_drop_media_file_mp4'

  // One file per entry, each with an HLS video, and with a whole MP4 when it says so.
  async function seedFiles(
    legacy: TestDatabase,
    files: { name: string; mp4: boolean }[],
  ): Promise<void> {
    for (const { name, mp4 } of files) {
      await legacy.pool.query(
        `insert into iam.object_claims (object_id, app, bytes)
         values ($1, 'cinema', 10), ($2, 'cinema', 20)`,
        [`${name}-mp4`, `${name}-video`],
      )
      await legacy.pool.query(
        `with file as (
           insert into cinema.media_files
             (object_id, filename, container, failed_copy_kinds, pending_copy_kinds)
           values ($1, $2, 'mp4', '{}', '{}') returning id
         )
         insert into cinema.video_variants (media_file_id, object_id)
         select id, $3 from file`,
        [mp4 ? `${name}-mp4` : null, `${name}.mp4`, `${name}-video`],
      )
    }
  }

  async function rows(legacy: TestDatabase, query: string) {
    return (await legacy.pool.query(query)).rows
  }

  const COLUMNS = `select column_name from information_schema.columns
    where table_schema = 'cinema' and table_name = 'media_files'
      and column_name in ('object_id', 'container') order by column_name`
  const CLAIMS = 'select * from iam.object_claims order by object_id'
  const FILES = 'select * from cinema.media_files order by filename'

  it('stops with a clear error and leaves Cinema unchanged while a file still has an MP4', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'cinema', TAG)
      await seedFiles(legacy, [
        { name: 'kept', mp4: true },
        { name: 'clean', mp4: false },
      ])
      const before = [await rows(legacy, FILES), await rows(legacy, CLAIMS)]

      const err = await migrateAll(legacy.pool).catch((e: Error) => e)

      expect(((err as Error).cause as Error).message).toMatch(
        /^1 media file\(s\) still store a whole MP4, so Cinema was not changed\./,
      )
      expect(await rows(legacy, COLUMNS)).toEqual([
        { column_name: 'container' },
        { column_name: 'object_id' },
      ])
      expect([await rows(legacy, FILES), await rows(legacy, CLAIMS)]).toEqual(
        before,
      )
    } finally {
      await legacy.drop()
    }
  }, 30_000)

  it('drops the columns and keeps every file, video and claim when no file has an MP4', async () => {
    const legacy = await createEmptyTestDatabase()
    try {
      await migrateBefore(legacy, 'cinema', TAG)
      await seedFiles(legacy, [
        { name: 'one', mp4: false },
        { name: 'two', mp4: false },
      ])
      const claims = await rows(legacy, CLAIMS)

      await migrateAll(legacy.pool)

      expect(await rows(legacy, COLUMNS)).toEqual([])
      expect(
        await rows(
          legacy,
          `select f.filename, v.object_id from cinema.media_files f
           join cinema.video_variants v on v.media_file_id = f.id
           order by f.filename`,
        ),
      ).toEqual([
        { filename: 'one.mp4', object_id: 'one-video' },
        { filename: 'two.mp4', object_id: 'two-video' },
      ])
      expect(await rows(legacy, CLAIMS)).toEqual(claims)
    } finally {
      await legacy.drop()
    }
  }, 30_000)
})
