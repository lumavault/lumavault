import { randomUUID } from 'node:crypto'
import {
  DB_SCHEMAS,
  DEFAULT_TEST_DATABASE_URL,
  TEST_DATABASE_PREFIX,
} from '#/db/constants.js'
import { createDatabase, loadSchemaModules, type Database } from '#/db/index.js'
import { pushSchema } from 'drizzle-kit/api'
import pg from 'pg'
import { inject } from 'vitest'

// Databases dropped at once by the global teardown, well under Postgres's default 100 connections.
const DROP_BATCH_SIZE = 20

// Postgres error code sent to connections ended by drop database with (force).
const ADMIN_SHUTDOWN = '57P01'

export interface TestDatabase extends Database {
  url: string
  /** Closes the pool. The database itself is dropped by the global teardown. */
  drop(): Promise<void>
}

/**
 * Creates a database holding every schema and table under src/db/schemas, copied from the
 * run's template. Each test file gets its own, so parallel runs and parallel worktrees never
 * share data.
 */
export function createTestDatabase(): Promise<TestDatabase> {
  return createRunDatabase(templateName(inject('testRunId')))
}

/** Creates a database with no tables, for tests that run migrations themselves. */
export function createEmptyTestDatabase(): Promise<TestDatabase> {
  return createRunDatabase()
}

/**
 * Creates the run's template database and pushes every schema into it, once, so test files
 * copy it instead of each pushing the schema again. A push takes seconds on a busy CI runner.
 */
export async function createSchemaTemplate(runId: string): Promise<void> {
  const serverUrl = testServerUrl()
  const name = templateName(runId)
  await withServer(serverUrl, (c) => c.query(`create database "${name}"`))
  const database = createDatabase(databaseUrl(serverUrl, name))
  try {
    await pushAllSchemas(database)
  } finally {
    // Postgres refuses to copy a template that still has open connections.
    await database.close()
  }
}

// The name starts with the run id so the global teardown drops only this run's databases.
async function createRunDatabase(template?: string): Promise<TestDatabase> {
  const serverUrl = testServerUrl()
  const name =
    runPrefix(inject('testRunId')) +
    randomUUID().replaceAll('-', '').slice(0, 20)
  const from = template ? ` template "${template}"` : ''
  await withServer(serverUrl, (c) =>
    c.query(`create database "${name}"${from}`),
  )

  const url = databaseUrl(serverUrl, name)
  const database = createDatabase(url)
  // pool.end resolves before sockets close, so a forced drop can still kill a closing client.
  database.pool.on('connect', (client) =>
    client.on('error', ignoreAdminShutdown),
  )
  return {
    ...database,
    url,
    drop: () => database.close(),
  }
}

/** Drops every database a test run created. Called once by the global teardown. */
export async function dropRunDatabases(runId: string): Promise<void> {
  const serverUrl = testServerUrl()
  const res = await withServer(serverUrl, (c) =>
    c.query<{ datname: string }>(
      'select datname from pg_database where starts_with(datname, $1)',
      [runPrefix(runId)],
    ),
  )
  // Drops running together share one checkpoint instead of waiting on one each. They run in
  // batches, since one connection per database would pass the server's connection limit.
  for (let i = 0; i < res.rows.length; i += DROP_BATCH_SIZE) {
    await Promise.all(
      res.rows
        .slice(i, i + DROP_BATCH_SIZE)
        .map(({ datname }) =>
          withServer(serverUrl, (c) =>
            c.query(`drop database if exists "${datname}" with (force)`),
          ),
        ),
    )
  }
}

function testServerUrl(): string {
  return process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL
}

function runPrefix(runId: string): string {
  return `${TEST_DATABASE_PREFIX}${runId}_`
}

function templateName(runId: string): string {
  return `${runPrefix(runId)}template`
}

function databaseUrl(serverUrl: string, name: string): string {
  const url = new URL(serverUrl)
  url.pathname = `/${name}`
  return url.toString()
}

function ignoreAdminShutdown(err: Error & { code?: string }): void {
  if (err.code !== ADMIN_SHUTDOWN) throw err
}

async function withServer<T>(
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

// Creates every schema and table declared under src/db/schemas in a database.
async function pushAllSchemas(database: Database): Promise<void> {
  // pushSchema skips migration SQL, so create the extensions the migrations create.
  await database.pool.query('create extension if not exists pg_trgm')
  const push = await pushSchema(await loadSchemaModules(), database.db, [
    ...DB_SCHEMAS,
  ])
  await push.apply()
}
