import { fileURLToPath, pathToFileURL } from 'node:url'
import { log, rootLogger } from '#/lib/logger.js'
import { listSourceFiles } from '#/server/source-files.js'
import { sql } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'

import {
  DB_BOOT_RETRY_INITIAL_MS,
  DB_BOOT_RETRY_MAX_MS,
  DB_BOOT_WAIT_MS,
  DB_CONNECTION_WAIT_MS,
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  DB_SCHEMAS,
  DB_STATEMENT_TIMEOUT_MS,
  SCHEMAS_DIR_NAME,
  type DbSchema,
} from './constants.js'
import { isPostgresNotReady, pgErrorCode } from './errors.js'

export { DB_SCHEMAS, type DbSchema } from './constants.js'

export type Db = NodePgDatabase

/** The pool database, or the transaction object handed to the callback of db.transaction. */
export type DbOrTx = Db | Parameters<Parameters<Db['transaction']>[0]>[0]

export interface Database {
  db: Db
  pool: pg.Pool
  close(): Promise<void>
}

/** Limits on how long a query may wait. Each defaults to its constant in db/constants.ts. */
export interface DatabaseTimeouts {
  connectionWaitMs?: number
  statementTimeoutMs?: number
  idleInTransactionTimeoutMs?: number
}

/**
 * Opens a connection pool whose queries give up instead of hanging when Postgres or its disk
 * stalls. Call close on shutdown.
 */
export function createDatabase(
  url: string,
  timeouts: DatabaseTimeouts = {},
): Database {
  const pool = new pg.Pool({
    connectionString: url,
    connectionTimeoutMillis: timeouts.connectionWaitMs ?? DB_CONNECTION_WAIT_MS,
    // Sent at connect time, so these are each session's defaults and reset returns to them.
    statement_timeout: timeouts.statementTimeoutMs ?? DB_STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout:
      timeouts.idleInTransactionTimeoutMs ?? DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  })
  // Without a listener, an idle client dropped by a Postgres restart crashes the process.
  // The pool discards that client and opens a fresh one on the next query.
  pool.on('error', logIdleClientError)
  return { db: drizzle(pool), pool, close: () => pool.end() }
}

function logIdleClientError(err: Error): void {
  const code = pgErrorCode(err)
  // Sockets keep the context of the request that opened them, so log() would name a stale request.
  rootLogger.error({ err, code }, 'postgres idle connection lost')
}

/** Resolves when Postgres answers a trivial query within timeoutMs, and rejects otherwise. */
export async function pingDatabase(
  db: Pick<Db, 'execute'>,
  timeoutMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`postgres did not answer within ${timeoutMs}ms`)),
      timeoutMs,
    )
  })
  try {
    await Promise.race([db.execute(sql`select 1`), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export interface WaitForDatabaseOptions {
  timeoutMs?: number
  initialDelayMs?: number
  maxDelayMs?: number
}

/**
 * Resolves once Postgres answers a query, retrying while it is still starting or unreachable.
 * Throws the last error when the wait runs out, and any other error at once, such as a wrong
 * password or a missing database.
 */
export async function waitForDatabase(
  pool: Pick<pg.Pool, 'query'>,
  options: WaitForDatabaseOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DB_BOOT_WAIT_MS
  const maxDelayMs = options.maxDelayMs ?? DB_BOOT_RETRY_MAX_MS
  let delayMs = options.initialDelayMs ?? DB_BOOT_RETRY_INITIAL_MS
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await pool.query('select 1')
      return
    } catch (err) {
      const remainingMs = deadline - Date.now()
      if (!isPostgresNotReady(err) || remainingMs <= 0) {
        throw err
      }
      const waitMs = Math.min(delayMs, remainingMs)
      log().warn(
        {
          code: pgErrorCode(err),
          reason: (err as Error).message,
          retry_in_ms: waitMs,
        },
        'postgres not ready, retrying',
      )
      await new Promise((resolve) => setTimeout(resolve, waitMs))
      delayMs = Math.min(delayMs * 2, maxDelayMs)
    }
  }
}

/** Parses one Postgres schema name from DB_SCHEMA. Throws when empty or unknown. */
export function parseSchemaName(value: string | undefined): DbSchema {
  const name = (value ?? '').trim()
  if (!name) {
    throw new Error(
      `DB_SCHEMA is required; expected one of ${DB_SCHEMAS.join(', ')}`,
    )
  }
  if (!(DB_SCHEMAS as readonly string[]).includes(name)) {
    throw new Error(
      `unknown schema ${name}; expected one of ${DB_SCHEMAS.join(', ')}`,
    )
  }
  return name as DbSchema
}

export const SCHEMAS_DIR = fileURLToPath(
  new URL(`./${SCHEMAS_DIR_NAME}/`, import.meta.url),
)

/** Imports every table file under dir, including subfolders, and merges their exports. */
export async function loadSchemaModules(
  dir: string = SCHEMAS_DIR,
): Promise<Record<string, unknown>> {
  const merged: Record<string, unknown> = {}
  for (const file of await listSourceFiles(dir)) {
    const mod = (await import(pathToFileURL(file).href)) as Record<
      string,
      unknown
    >
    for (const [name, value] of Object.entries(mod)) {
      if (name in merged && merged[name] !== value) {
        throw new Error(
          `schema export ${name} is defined twice; rename one (${file})`,
        )
      }
      merged[name] = value
    }
  }
  return merged
}
