import { access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sql } from 'drizzle-orm'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

import {
  DB_SCHEMAS,
  MIGRATIONS_DIR_NAME,
  MIGRATIONS_LOCK_KEY,
  MIGRATIONS_TABLE,
  type DbSchema,
} from './constants.js'
import { isDuplicateSchemaObject } from './errors.js'
import { createDatabase, type Db } from './index.js'

export const MIGRATIONS_DIR = fileURLToPath(
  new URL(`../../${MIGRATIONS_DIR_NAME}/`, import.meta.url),
)

export interface MigrateOptions {
  migrationsDir?: string
}

/** True when a path exists on disk. Only ENOENT returns false; other errors rethrow. */
export async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw err
  }
}

/**
 * Runs fn on a dedicated connection holding a session-level Postgres advisory lock so two API
 * processes starting together serialize migrations and never race on DDL or schema creation.
 */
export async function withMigrationLock<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  let locked = false
  let releaseErr: Error | undefined
  try {
    // Waiting for another process's migrations and slow DDL may outlast the pool's limit.
    await client.query('set statement_timeout = 0')
    await client.query('select pg_advisory_lock($1)', [MIGRATIONS_LOCK_KEY])
    locked = true
    return await fn(client)
  } finally {
    try {
      if (locked) {
        await client.query('select pg_advisory_unlock($1)', [
          MIGRATIONS_LOCK_KEY,
        ])
      }
      await client.query('reset statement_timeout')
    } catch (err) {
      // Destroy the client rather than return one that may hold the lock or lack a statement limit.
      releaseErr = err instanceof Error ? err : new Error(String(err))
    }
    client.release(releaseErr)
  }
}

/** True when schema's Drizzle migration table exists and contains at least one entry. */
export async function hasRecordedMigrations(
  db: Db,
  schema: DbSchema,
): Promise<boolean> {
  const regclass = `"${schema}"."${MIGRATIONS_TABLE}"`
  const existsRes = await db.execute<{ rel: string | null }>(
    sql`select to_regclass(${regclass}) as rel`,
  )
  if (!existsRes.rows[0]?.rel) {
    return false
  }
  const rowRes = await db.execute<{ has_rows: boolean }>(
    sql`select exists(select 1 from ${sql.identifier(schema)}.${sql.identifier(MIGRATIONS_TABLE)}) as has_rows`,
  )
  return rowRes.rows[0]?.has_rows === true
}

// Applies every migration whose SQL hash is not yet recorded in the schema's tracking table.
// Tracking by hash instead of Drizzle's latest created_at watermark lets worktrees sharing one
// Postgres rebase migrations or merge them out of timestamp order without re-running or skipping DDL.
async function applySchemaMigrations(
  db: Db,
  schema: DbSchema,
  migrationsFolder: string,
): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder })
  await db.execute(sql`create schema if not exists ${sql.identifier(schema)}`)
  await db.execute(sql`
    create table if not exists ${sql.identifier(schema)}.${sql.identifier(MIGRATIONS_TABLE)} (
      id serial primary key,
      hash text not null,
      created_at bigint
    )
  `)
  const appliedRes = await db.execute<{ hash: string }>(sql`
    select hash from ${sql.identifier(schema)}.${sql.identifier(MIGRATIONS_TABLE)}
  `)
  const appliedHashes = new Set(appliedRes.rows.map((row) => row.hash))
  const pending = migrations.filter(
    (migration) => !appliedHashes.has(migration.hash),
  )
  if (pending.length === 0) {
    return
  }
  await db.transaction(async (tx) => {
    for (const migration of pending) {
      for (const stmt of migration.sql) {
        if (stmt.trim()) {
          await tx.execute(sql.raw(stmt))
        }
      }
      await tx.execute(sql`
        insert into ${sql.identifier(schema)}.${sql.identifier(MIGRATIONS_TABLE)} ("hash", "created_at")
        values (${migration.hash}, ${migration.folderMillis})
      `)
    }
  })
}

// Applies pending migrations for every schema that has a migrations folder, in order:
// auth, iam, photos, cinema, arcade. Each schema creates itself and tracks applied SQL hashes
// in its own migrations table.
export async function migrateAll(
  pool: pg.Pool,
  options: MigrateOptions = {},
): Promise<DbSchema[]> {
  const migrationsDir = options.migrationsDir ?? MIGRATIONS_DIR
  return withMigrationLock(pool, async (client) => {
    const clientDb = drizzle(client)
    const migrated: DbSchema[] = []
    for (const schema of DB_SCHEMAS) {
      const folder = join(migrationsDir, schema)
      if (!(await pathExists(folder))) {
        continue
      }
      const hadMigrations = await hasRecordedMigrations(clientDb, schema)
      try {
        await applySchemaMigrations(clientDb, schema, folder)
      } catch (err) {
        if (!hadMigrations && isDuplicateSchemaObject(err)) {
          throw new Error(
            `schema "${schema}" already has objects but no recorded migrations; if this database was created with db:push, run pnpm --filter @lumavault/api db:baseline first`,
            { cause: err },
          )
        }
        throw err
      }
      migrated.push(schema)
    }
    return migrated
  })
}

async function runCli(): Promise<void> {
  const url = process.env.DATABASE_URL
  if (!url) {
    console.error('DATABASE_URL is required')
    process.exit(1)
  }
  const database = createDatabase(url)
  try {
    const migrated = await migrateAll(database.pool)
    console.info(`migrated schemas: ${migrated.join(', ')}`)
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
