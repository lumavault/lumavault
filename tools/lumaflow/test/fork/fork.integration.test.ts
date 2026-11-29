import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLease, saveLease } from '#/fork/lease'
import {
  createDatabase,
  createForkManager,
  dropDatabase,
  generateDatabaseName,
  listManagedDatabases,
  sweepOrphans,
  type StackDefinition,
} from '#/index'
import pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'

const ADMIN_DB_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://lumavault:lumavault@localhost:5432/lumavault'

const tempDirs: string[] = []
const extraDbs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lumaflow-int-'))
  tempDirs.push(dir)
  return dir
}

async function queryRows<T extends pg.QueryResultRow>(
  dbUrl: string,
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: dbUrl })
  await client.connect()
  try {
    const res = await client.query<T>(sql, params)
    return res.rows
  } finally {
    await client.end()
  }
}

afterEach(async () => {
  while (extraDbs.length > 0) {
    const db = extraDbs.pop()
    if (db) await dropDatabase(ADMIN_DB_URL, db).catch(() => {})
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('fork manager Postgres integration', () => {
  it('forks 4 parallel branches from one checkpoint without 55006 errors and isolates DB and file writes', async () => {
    const stateDir = await makeTempDir()
    const testPrefix = `lf_t${process.pid % 1000}_`

    const stack: StackDefinition<{ dbUrl: string; dataDir: string }> = {
      adminDatabaseUrl: ADMIN_DB_URL,
      databases: [
        {
          name: 'main',
          async init(dbUrl) {
            await queryRows(
              dbUrl,
              'create table items (id serial primary key, label text not null)',
            )
            await queryRows(
              dbUrl,
              "insert into items (label) values ('root-item')",
            )
          },
        },
      ],
      dirs: ['blobs'],
      ports: ['api'],
      async start(ctx) {
        return {
          services: [],
          handles: {
            dbUrl: ctx.databases.main!.url,
            dataDir: ctx.dirs.blobs!,
          },
        }
      },
    }

    const manager = await createForkManager({
      stateDir,
      stack,
      dbPrefix: testPrefix,
      installSignalHandlers: false,
    })

    try {
      await manager.initRootCheckpoint('root')
      const setup = await manager.fork('root')
      await queryRows(
        setup.handles.dbUrl,
        "insert into items (label) values ('checkpoint-item')",
      )
      await writeFile(join(setup.handles.dataDir, 'blob.txt'), 'v1', 'utf8')

      // Leave an open pool connection behind to verify saveCheckpoint drains it cleanly.
      const lingering = new pg.Client({ connectionString: setup.handles.dbUrl })
      await lingering.connect()
      lingering.on('error', () => {})

      await manager.saveCheckpoint(setup, { id: 'seeded' })
      await lingering.end().catch(() => {})

      const forks = await Promise.all([
        manager.fork('seeded'),
        manager.fork('seeded'),
        manager.fork('seeded'),
        manager.fork('seeded'),
      ])

      await Promise.all(
        forks.map(async (branch, idx) => {
          await queryRows(
            branch.handles.dbUrl,
            'insert into items (label) values ($1)',
            [`branch-${idx}`],
          )
          await writeFile(
            join(branch.handles.dataDir, 'blob.txt'),
            `branch-${idx}`,
            'utf8',
          )
        }),
      )

      for (let idx = 0; idx < forks.length; idx++) {
        const branch = forks[idx]!
        const rows = await queryRows<{ label: string }>(
          branch.handles.dbUrl,
          'select label from items order by id',
        )
        expect(rows.map((r) => r.label)).toEqual([
          'root-item',
          'checkpoint-item',
          `branch-${idx}`,
        ])
        expect(
          await readFile(join(branch.handles.dataDir, 'blob.txt'), 'utf8'),
        ).toBe(`branch-${idx}`)
      }

      await Promise.all(forks.map((branch) => manager.teardownBranch(branch)))
      await manager.pruneSupersededCheckpoints(new Set())
    } finally {
      await manager.close()
    }

    expect(await listManagedDatabases(ADMIN_DB_URL, testPrefix)).toEqual([])
  })

  it('sweeps dead-PID orphan DBs while leaving active live-replay DBs untouched', async () => {
    const stateDir = await makeTempDir()
    const testPrefix = `lf_o${process.pid % 1000}_`

    const orphanDb = generateDatabaseName(testPrefix)
    const activeDb = generateDatabaseName(testPrefix)
    extraDbs.push(orphanDb, activeDb)
    await createDatabase(ADMIN_DB_URL, orphanDb)
    await createDatabase(ADMIN_DB_URL, activeDb)

    const deadLease = await createLease(stateDir, 'run', 999999)
    await saveLease(stateDir, { ...deadLease, databases: [orphanDb] })

    const activeLease = await createLease(stateDir, 'session', process.pid)
    await saveLease(stateDir, { ...activeLease, databases: [activeDb] })

    const swept = await sweepOrphans({
      stateDir,
      adminDatabaseUrl: ADMIN_DB_URL,
      dbPrefix: testPrefix,
      isAlive: (pid) => pid === process.pid,
    })

    expect(swept.droppedDatabases).toEqual([orphanDb])
    expect(await listManagedDatabases(ADMIN_DB_URL, testPrefix)).toEqual([
      activeDb,
    ])
  })
})
