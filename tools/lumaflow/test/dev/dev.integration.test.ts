import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEV_DB_PREFIX, GOLDEN_DIR_NAME } from '#/dev/constants'
import {
  forkWorktree,
  removeFork,
  resetFork,
  snapshotGolden,
  sweepForks,
  type DevConfig,
} from '#/dev/dev'
import { mainCheckout } from '#/dev/git'
import { maintenanceUrl } from '#/dev/postgres'
import {
  createDatabase,
  databaseUrlForName,
  DB_PREFIX,
  dropDatabase,
  listManagedDatabases,
} from '#/index'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// Forks and snapshots run against a shared Postgres; the fork test checks its own 30 second limit.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://lumavault:lumavault@localhost:5432/lumavault'
const ADMIN_URL = maintenanceUrl(DATABASE_URL)
const TAG = `${process.pid % 100000}`
// Neither prefix may start with lvdev_ or lf_, so a real sweep running alongside never drops them.
const PREFIX = `lvtest${TAG}_`
const SOURCE_DB = `lvsrc${TAG}`
const FLOW_DB = `${DB_PREFIX}devtest${TAG}`

let repo: string
let config: DevConfig

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

async function query<T extends pg.QueryResultRow>(
  db: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = new pg.Client({
    connectionString: databaseUrlForName(DATABASE_URL, db),
  })
  await client.connect()
  try {
    return (await client.query<T>(sql, params)).rows
  } finally {
    await client.end()
  }
}

async function jobStatuses(db: string): Promise<string[]> {
  const rows = await query<{ status: string }>(
    db,
    'select status::text from cinema.download_jobs order by id',
  )
  return rows.map((row) => row.status)
}

async function cleanupDatabases(): Promise<void> {
  for (const db of await listManagedDatabases(ADMIN_URL, PREFIX)) {
    await dropDatabase(ADMIN_URL, db)
  }
  await dropDatabase(ADMIN_URL, SOURCE_DB)
  await dropDatabase(ADMIN_URL, FLOW_DB)
}

beforeAll(async () => {
  await cleanupDatabases()
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'lumaflow-dev-')))
  git(repo, 'init', '-q', '-b', 'main')
  git(
    repo,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  )
  mkdirSync(join(repo, '.lumavault', 'chunkstore', 'ab'), { recursive: true })
  writeFileSync(join(repo, '.lumavault', 'chunkstore', 'ab', 'abcd'), 'chunk')
  mkdirSync(join(repo, '.lumavault', 'metadata'), { recursive: true })
  writeFileSync(join(repo, '.lumavault', 'metadata', 'index'), 'main')

  await createDatabase(ADMIN_URL, SOURCE_DB)
  await query(
    SOURCE_DB,
    `create schema cinema;
     create type cinema.download_job_status as enum ('queued', 'downloading', 'ready', 'unavailable', 'cancelled');
     create table cinema.download_jobs (id int primary key, status cinema.download_job_status not null, updated_at timestamptz not null default now());
     insert into cinema.download_jobs (id, status) values (1, 'queued'), (2, 'downloading'), (3, 'ready');
     create table notes (body text not null);`,
  )
  await createDatabase(ADMIN_URL, FLOW_DB)

  config = {
    mainRoot: await mainCheckout(repo),
    databaseUrl: DATABASE_URL,
    sourceDb: SOURCE_DB,
    prefix: PREFIX,
  }
})

afterAll(async () => {
  await cleanupDatabases()
  if (repo) rmSync(repo, { recursive: true, force: true })
})

describe('lumaflow dev golden snapshot and forks', () => {
  it('refuses to snapshot while a client uses the source and leaves that client connected', async () => {
    const client = new pg.Client({
      connectionString: databaseUrlForName(DATABASE_URL, SOURCE_DB),
    })
    await client.connect()
    try {
      await expect(snapshotGolden(config)).rejects.toThrow(
        /refusing to snapshot while 1 client/,
      )
      expect((await client.query('select 1 as ok')).rows[0]).toEqual({
        ok: 1,
      })
    } finally {
      await client.end()
    }
  })

  it('saves the golden snapshot and cancels pending downloads in the snapshot only', async () => {
    expect(await snapshotGolden(config)).toEqual({ cancelledDownloads: 2 })
    expect(await jobStatuses(`${PREFIX}golden`)).toEqual([
      'cancelled',
      'cancelled',
      'ready',
    ])
    expect(await jobStatuses(SOURCE_DB)).toEqual([
      'queued',
      'downloading',
      'ready',
    ])
    expect(
      readFileSync(join(repo, GOLDEN_DIR_NAME, 'metadata', 'index'), 'utf8'),
    ).toBe('main')
  })

  it('forks quickly and keeps writes inside one fork', async () => {
    const wtA = join(repo, 'wt-a')
    const wtB = join(repo, 'wt-b')
    git(repo, 'worktree', 'add', '-q', '--detach', wtA)
    git(repo, 'worktree', 'add', '-q', '--detach', wtB)

    const startedAt = Date.now()
    const a = await forkWorktree(config, wtA)
    const b = await forkWorktree(config, wtB)
    expect(Date.now() - startedAt).toBeLessThan(30_000)
    expect(a.created && b.created).toBe(true)
    expect(a.fork.database).toBe(`${PREFIX}wt_a`)
    expect(await forkWorktree(config, wtA)).toEqual({
      fork: a.fork,
      created: false,
    })

    await query(a.fork.database, `insert into notes (body) values ('from a')`)
    writeFileSync(join(a.fork.dataDir, 'metadata', 'index'), 'changed in a')

    expect(await query(b.fork.database, 'select body from notes')).toEqual([])
    expect(await query(SOURCE_DB, 'select body from notes')).toEqual([])
    expect(
      readFileSync(join(b.fork.dataDir, 'metadata', 'index'), 'utf8'),
    ).toBe('main')
    expect(
      readFileSync(join(repo, '.lumavault', 'metadata', 'index'), 'utf8'),
    ).toBe('main')

    const reset = await resetFork(config, wtA)
    expect(await query(reset.database, 'select body from notes')).toEqual([])
    expect(readFileSync(join(reset.dataDir, 'metadata', 'index'), 'utf8')).toBe(
      'main',
    )
  })

  it('refuses to fork the main checkout', async () => {
    await expect(forkWorktree(config, config.mainRoot)).rejects.toThrow(
      /main checkout keeps the shared data/,
    )
  })

  it('sweeps copies of deleted worktrees and nothing else', async () => {
    git(repo, 'worktree', 'remove', '--force', join(repo, 'wt-b'))

    expect(await sweepForks(config)).toEqual({
      droppedDatabases: [`${PREFIX}wt_b`],
      removedDirs: [join(config.mainRoot, '.lumaflow/dev/forks', 'wt_b')],
    })
    const left = await listManagedDatabases(ADMIN_URL, PREFIX)
    expect(left).toEqual([`${PREFIX}golden`, `${PREFIX}wt_a`])
    expect(await listManagedDatabases(ADMIN_URL, FLOW_DB)).toEqual([FLOW_DB])

    // The flow sweep lists only lf_ databases, and the real dev prefix never lists them.
    const flowDbs = await listManagedDatabases(ADMIN_URL, DB_PREFIX)
    expect(flowDbs.some((db) => left.includes(db))).toBe(false)
    const devDbs = await listManagedDatabases(ADMIN_URL, DEV_DB_PREFIX)
    expect(devDbs.some((db) => db.startsWith(DB_PREFIX))).toBe(false)
  })

  it('removes one worktree copy', async () => {
    const fork = await removeFork(config, join(repo, 'wt-a'))
    expect(existsSync(fork.dataDir)).toBe(false)
    expect(await listManagedDatabases(ADMIN_URL, PREFIX)).toEqual([
      `${PREFIX}golden`,
    ])
  })
})
