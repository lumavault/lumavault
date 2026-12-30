import { randomBytes } from 'node:crypto'
import pg from 'pg'

import {
  DB_ID_HEX_LENGTH,
  DB_PREFIX,
  DEFAULT_DRAIN_INTERVAL_MS,
  DEFAULT_DRAIN_TIMEOUT_MS,
  MAX_PG_IDENTIFIER_LENGTH,
  PG_CLONE_LOCK_KEY_1,
  PG_CLONE_LOCK_KEY_2,
} from './constants'

const IDENT_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/
const INVALID_CATALOG_NAME = '3D000'

export function quoteIdent(ident: string): string {
  if (
    ident.length === 0 ||
    ident.length > MAX_PG_IDENTIFIER_LENGTH ||
    !IDENT_PATTERN.test(ident)
  ) {
    throw new Error(`invalid Postgres identifier: ${ident}`)
  }
  return `"${ident}"`
}

export function generateDatabaseName(prefix = DB_PREFIX): string {
  const hex = randomBytes(Math.ceil(DB_ID_HEX_LENGTH / 2))
    .toString('hex')
    .slice(0, DB_ID_HEX_LENGTH)
  const name = `${prefix}${hex}`
  quoteIdent(name)
  return name
}

export function databaseUrlForName(adminUrl: string, dbName: string): string {
  quoteIdent(dbName)
  const url = new URL(adminUrl)
  url.pathname = `/${dbName}`
  return url.toString()
}

export async function withAdminClient<T>(
  adminUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

async function drainWithClient(
  client: pg.Client,
  dbName: string,
  timeoutMs: number,
  intervalMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (true) {
    const active = await client.query<{ pid: number }>(
      `select pid from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
      [dbName],
    )
    if (active.rows.length === 0) {
      return
    }
    await client.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
      [dbName],
    )
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out waiting for ${active.rows.length} connection(s) to close on database ${dbName}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

export async function createDatabase(
  adminUrl: string,
  dbName: string,
): Promise<void> {
  const quoted = quoteIdent(dbName)
  await withAdminClient(adminUrl, async (client) => {
    await client.query(`create database ${quoted}`)
  })
}

export async function drainDatabase(
  adminUrl: string,
  dbName: string,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  quoteIdent(dbName)
  const timeoutMs = options.timeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS
  const intervalMs = options.intervalMs ?? DEFAULT_DRAIN_INTERVAL_MS
  await withAdminClient(adminUrl, (client) =>
    drainWithClient(client, dbName, timeoutMs, intervalMs),
  )
}

// Serializes template clones behind a Postgres advisory lock and terminates lingering
// source connections so parallel forks from one parent database never fail with 55006.
export async function cloneDatabase(
  adminUrl: string,
  sourceDb: string,
  targetDb: string,
  options: { drainTimeoutMs?: number; drainIntervalMs?: number } = {},
): Promise<void> {
  const quotedSource = quoteIdent(sourceDb)
  const quotedTarget = quoteIdent(targetDb)
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS
  const drainIntervalMs = options.drainIntervalMs ?? DEFAULT_DRAIN_INTERVAL_MS

  await withAdminClient(adminUrl, async (client) => {
    await client.query('select pg_advisory_lock($1, $2)', [
      PG_CLONE_LOCK_KEY_1,
      PG_CLONE_LOCK_KEY_2,
    ])
    try {
      await drainWithClient(client, sourceDb, drainTimeoutMs, drainIntervalMs)
      await client.query(
        `create database ${quotedTarget} template ${quotedSource}`,
      )
    } finally {
      await client.query('select pg_advisory_unlock($1, $2)', [
        PG_CLONE_LOCK_KEY_1,
        PG_CLONE_LOCK_KEY_2,
      ])
    }
  })
}

export async function dropDatabase(
  adminUrl: string,
  dbName: string,
): Promise<void> {
  const quoted = quoteIdent(dbName)
  await withAdminClient(adminUrl, async (client) => {
    // Clearing is_template defensively prevents Postgres from rejecting forced drops.
    try {
      await client.query(`alter database ${quoted} with is_template false`)
    } catch (err) {
      if ((err as { code?: string }).code !== INVALID_CATALOG_NAME) {
        throw err
      }
      return
    }
    await client.query(`drop database if exists ${quoted} with (force)`)
  })
}

export async function listManagedDatabases(
  adminUrl: string,
  prefix = DB_PREFIX,
): Promise<string[]> {
  const escaped = prefix
    .replaceAll('\\', '\\\\')
    .replaceAll('_', '\\_')
    .replaceAll('%', '\\%')
  return withAdminClient(adminUrl, async (client) => {
    const res = await client.query<{ datname: string }>(
      `select datname from pg_database where datname like $1 escape '\\' order by datname`,
      [`${escaped}%`],
    )
    return res.rows.map((row) => row.datname)
  })
}
