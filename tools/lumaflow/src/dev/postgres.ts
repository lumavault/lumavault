import pg from 'pg'

import { quoteIdent } from '../fork/postgres'
import {
  ACTIVE_DOWNLOAD_STATUSES,
  CANCELLED_DOWNLOAD_STATUS,
  MAINTENANCE_DB,
} from './constants'

const OBJECT_IN_USE = '55006'

async function withClient<T>(
  url: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

export function maintenanceUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl)
  url.pathname = `/${MAINTENANCE_DB}`
  return url.toString()
}

// Names every client connected to dbName, other than this check itself.
export async function connectedClients(
  adminUrl: string,
  dbName: string,
): Promise<string[]> {
  return withClient(adminUrl, async (client) => {
    const res = await client.query<{ who: string }>(
      `select coalesce(nullif(application_name, ''), usename, 'unknown') || ' (pid ' || pid || ')' as who
         from pg_stat_activity where datname = $1 and pid <> pg_backend_pid() order by pid`,
      [dbName],
    )
    return res.rows.map((row) => row.who)
  })
}

// Copies a database without ending anyone's connection: Postgres itself refuses the copy if a
// client connects to the source between the caller's check and this statement.
export async function copyIdleDatabase(
  adminUrl: string,
  sourceDb: string,
  targetDb: string,
): Promise<void> {
  const source = quoteIdent(sourceDb)
  const target = quoteIdent(targetDb)
  await withClient(adminUrl, async (client) => {
    try {
      await client.query(`create database ${target} template ${source}`)
    } catch (err) {
      if ((err as { code?: string }).code === OBJECT_IN_USE) {
        throw new Error(
          `a client connected to ${sourceDb} during the snapshot; stop it and try again`,
        )
      }
      throw err
    }
  })
}

// Returns how many jobs were cancelled; a database without the Cinema schema has none.
export async function cancelActiveDownloads(dbUrl: string): Promise<number> {
  return withClient(dbUrl, async (client) => {
    const table = await client.query<{ name: string | null }>(
      `select to_regclass('cinema.download_jobs')::text as name`,
    )
    if (!table.rows[0]?.name) return 0
    const res = await client.query(
      `update cinema.download_jobs set status = $1, updated_at = now() where status = any($2::text[]::cinema.download_job_status[])`,
      [CANCELLED_DOWNLOAD_STATUS, ACTIVE_DOWNLOAD_STATUSES],
    )
    return res.rowCount ?? 0
  })
}

export async function renameDatabase(
  adminUrl: string,
  from: string,
  to: string,
): Promise<void> {
  const quotedFrom = quoteIdent(from)
  const quotedTo = quoteIdent(to)
  await withClient(adminUrl, async (client) => {
    await client.query(`alter database ${quotedFrom} rename to ${quotedTo}`)
  })
}

export async function databaseExists(
  adminUrl: string,
  dbName: string,
): Promise<boolean> {
  return withClient(adminUrl, async (client) => {
    const res = await client.query(
      `select 1 from pg_database where datname = $1`,
      [dbName],
    )
    return res.rows.length > 0
  })
}
