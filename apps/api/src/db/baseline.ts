import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rootLogger } from '#/lib/logger.js'
import { sql } from 'drizzle-orm'
import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

import { DB_SCHEMAS, MIGRATIONS_TABLE, type DbSchema } from './constants.js'
import { createDatabase, type Db } from './index.js'
import {
  hasRecordedMigrations,
  MIGRATIONS_DIR,
  pathExists,
  withMigrationLock,
  type MigrateOptions,
} from './migrate.js'

export interface BaselineResult {
  baselined: DbSchema[]
  alreadyBaselined: DbSchema[]
  skippedEmpty: DbSchema[]
}

interface JournalFile {
  entries: Array<{ idx: number; tag: string; when: number }>
}

interface SnapshotTable {
  name: string
  schema?: string
  columns: Record<string, { name: string }>
}

interface SnapshotEnum {
  name: string
  schema?: string
  values: string[]
}

interface SnapshotFile {
  tables?: Record<string, SnapshotTable>
  enums?: Record<string, SnapshotEnum>
}

interface PendingBaseline {
  schema: DbSchema
  migration: MigrationMeta
}

async function loadBaselineSpec(
  folder: string,
): Promise<{ migration: MigrationMeta; snapshot: SnapshotFile }> {
  const migrations = readMigrationFiles({ migrationsFolder: folder })
  const journal = JSON.parse(
    await readFile(join(folder, 'meta', '_journal.json'), 'utf8'),
  ) as JournalFile
  const firstEntry = journal.entries[0]
  const firstMigration = migrations[0]
  if (!firstEntry || !firstMigration) {
    throw new Error(`migrations folder ${folder} has no baseline entry`)
  }
  const snapshotName = `${String(firstEntry.idx).padStart(4, '0')}_snapshot.json`
  const snapshot = JSON.parse(
    await readFile(join(folder, 'meta', snapshotName), 'utf8'),
  ) as SnapshotFile
  return { migration: firstMigration, snapshot }
}

async function listSchemaTables(
  db: Db,
  schema: DbSchema,
): Promise<Set<string>> {
  const res = await db.execute<{ table_name: string }>(sql`
    select table_name from information_schema.tables
    where table_schema = ${schema}
      and table_type = 'BASE TABLE'
      and table_name <> ${MIGRATIONS_TABLE}
  `)
  return new Set(res.rows.map((r) => r.table_name))
}

async function listSchemaColumns(
  db: Db,
  schema: DbSchema,
): Promise<Map<string, Set<string>>> {
  const res = await db.execute<{ table_name: string; column_name: string }>(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = ${schema}
  `)
  const byTable = new Map<string, Set<string>>()
  for (const row of res.rows) {
    let cols = byTable.get(row.table_name)
    if (!cols) {
      cols = new Set()
      byTable.set(row.table_name, cols)
    }
    cols.add(row.column_name)
  }
  return byTable
}

async function listSchemaEnums(
  db: Db,
  schema: DbSchema,
): Promise<Map<string, Set<string>>> {
  const res = await db.execute<{ enum_name: string; enum_value: string }>(sql`
    select t.typname as enum_name, e.enumlabel as enum_value
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    join pg_enum e on e.enumtypid = t.oid
    where n.nspname = ${schema}
  `)
  const byEnum = new Map<string, Set<string>>()
  for (const row of res.rows) {
    let values = byEnum.get(row.enum_name)
    if (!values) {
      values = new Set()
      byEnum.set(row.enum_name, values)
    }
    values.add(row.enum_value)
  }
  return byEnum
}

function findBaselineMismatches(
  schema: DbSchema,
  snapshot: SnapshotFile,
  tables: Set<string>,
  columns: Map<string, Set<string>>,
  enums: Map<string, Set<string>>,
): string[] {
  const missing: string[] = []
  for (const table of Object.values(snapshot.tables ?? {})) {
    if ((table.schema ?? 'public') !== schema) {
      continue
    }
    if (!tables.has(table.name)) {
      missing.push(`missing table ${schema}.${table.name}`)
      continue
    }
    const actualCols = columns.get(table.name) ?? new Set<string>()
    for (const col of Object.values(table.columns)) {
      if (!actualCols.has(col.name)) {
        missing.push(`missing column ${schema}.${table.name}.${col.name}`)
      }
    }
  }
  for (const enumDef of Object.values(snapshot.enums ?? {})) {
    if ((enumDef.schema ?? 'public') !== schema) {
      continue
    }
    const actualValues = enums.get(enumDef.name)
    if (!actualValues) {
      missing.push(`missing enum ${schema}.${enumDef.name}`)
      continue
    }
    for (const value of enumDef.values) {
      if (!actualValues.has(value)) {
        missing.push(`missing enum value ${schema}.${enumDef.name}.${value}`)
      }
    }
  }
  return missing
}

/**
 * One-time transition helper for databases previously managed with db:push. For each schema
 * that already has tables and no recorded migrations, verifies every table, column, and enum
 * from the 0000 baseline snapshot exists, then stamps that baseline as applied without
 * modifying any user data. Schemas with no tables yet are skipped so migrateAll creates them.
 */
export async function baselineExistingDatabase(
  pool: pg.Pool,
  options: MigrateOptions = {},
): Promise<BaselineResult> {
  const migrationsDir = options.migrationsDir ?? MIGRATIONS_DIR
  return withMigrationLock(pool, async (client) => {
    const clientDb = drizzle(client)
    const alreadyBaselined: DbSchema[] = []
    const skippedEmpty: DbSchema[] = []
    const pending: PendingBaseline[] = []
    const mismatches: string[] = []

    for (const schema of DB_SCHEMAS) {
      const folder = join(migrationsDir, schema)
      if (!(await pathExists(folder))) {
        continue
      }
      if (await hasRecordedMigrations(clientDb, schema)) {
        alreadyBaselined.push(schema)
        continue
      }
      const [tables, enums] = await Promise.all([
        listSchemaTables(clientDb, schema),
        listSchemaEnums(clientDb, schema),
      ])
      if (tables.size === 0 && enums.size === 0) {
        skippedEmpty.push(schema)
        continue
      }
      const { migration, snapshot } = await loadBaselineSpec(folder)
      const columns = await listSchemaColumns(clientDb, schema)
      mismatches.push(
        ...findBaselineMismatches(schema, snapshot, tables, columns, enums),
      )
      pending.push({ schema, migration })
    }

    if (mismatches.length > 0) {
      throw new Error(
        `cannot baseline database; existing schema does not match baseline migration:\n- ${mismatches.join('\n- ')}`,
      )
    }

    const baselined: DbSchema[] = []
    if (pending.length > 0) {
      await clientDb.transaction(async (tx) => {
        for (const { schema, migration } of pending) {
          await tx.execute(sql`
            create table if not exists ${sql.identifier(schema)}.${sql.identifier(MIGRATIONS_TABLE)} (
              id serial primary key,
              hash text not null,
              created_at bigint
            )
          `)
          await tx.execute(sql`
            insert into ${sql.identifier(schema)}.${sql.identifier(MIGRATIONS_TABLE)} ("hash", "created_at")
            values (${migration.hash}, ${migration.folderMillis})
          `)
          baselined.push(schema)
        }
      })
    }

    return { baselined, alreadyBaselined, skippedEmpty }
  })
}

async function runCli(): Promise<void> {
  const url = process.env.DATABASE_URL
  if (!url) {
    rootLogger.error('DATABASE_URL is required')
    process.exit(1)
  }
  const database = createDatabase(url)
  try {
    const result = await baselineExistingDatabase(database.pool)
    rootLogger.info(
      {
        stamped: result.baselined,
        already: result.alreadyBaselined,
        empty: result.skippedEmpty,
      },
      'baseline complete',
    )
  } finally {
    await database.close()
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await runCli()
}
