import { readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { MAX_PG_IDENTIFIER_LENGTH } from '../fork/constants'
import { cloneDir } from '../fork/fs'
import {
  cloneDatabase,
  databaseUrlForName,
  dropDatabase,
  listManagedDatabases,
} from '../fork/postgres'
import { assertCanClone } from './clone'
import {
  DATA_DIR_NAME,
  DEV_DB_PREFIX,
  FORKS_DIR,
  GOLDEN_DIR_NAME,
  GOLDEN_NEXT_DIR_NAME,
  GOLDEN_NEXT_SUFFIX,
  GOLDEN_SUFFIX,
  MAIN_DB,
} from './constants'
import { listWorktrees } from './git'
import {
  cancelActiveDownloads,
  connectedClients,
  copyIdleDatabase,
  databaseExists,
  maintenanceUrl,
  renameDatabase,
} from './postgres'

export interface DevConfig {
  // The main checkout, which owns the golden snapshot and every fork's folder.
  readonly mainRoot: string
  // Any database URL on the dev server; forks reuse its host and credentials.
  readonly databaseUrl: string
  readonly sourceDb?: string
  readonly prefix?: string
}

export interface ForkInfo {
  readonly name: string
  readonly database: string
  readonly databaseUrl: string
  readonly dataDir: string
}

interface Layout {
  readonly mainRoot: string
  readonly adminUrl: string
  readonly databaseUrl: string
  readonly sourceDb: string
  readonly prefix: string
  readonly goldenDb: string
  readonly goldenNextDb: string
  readonly dataDir: string
  readonly goldenDir: string
  readonly goldenNextDir: string
  readonly forksDir: string
}

function layout(config: DevConfig): Layout {
  const prefix = config.prefix ?? DEV_DB_PREFIX
  return {
    mainRoot: config.mainRoot,
    adminUrl: maintenanceUrl(config.databaseUrl),
    databaseUrl: config.databaseUrl,
    sourceDb: config.sourceDb ?? MAIN_DB,
    prefix,
    goldenDb: `${prefix}${GOLDEN_SUFFIX}`,
    goldenNextDb: `${prefix}${GOLDEN_NEXT_SUFFIX}`,
    dataDir: join(config.mainRoot, DATA_DIR_NAME),
    goldenDir: join(config.mainRoot, GOLDEN_DIR_NAME),
    goldenNextDir: join(config.mainRoot, GOLDEN_NEXT_DIR_NAME),
    forksDir: join(config.mainRoot, FORKS_DIR),
  }
}

// Turns a worktree folder name into a Postgres-safe fork name, for example
// awesome-hypatia-a70a14 becomes awesome_hypatia_a70a14.
export function forkName(worktreePath: string): string {
  return basename(worktreePath)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

function checkedFork(l: Layout, worktreePath: string): ForkInfo {
  if (worktreePath === l.mainRoot) {
    throw new Error(
      'the main checkout keeps the shared data; run this in a worktree',
    )
  }
  const name = forkName(worktreePath)
  if (name.length === 0 || name.startsWith(GOLDEN_SUFFIX)) {
    throw new Error(
      `worktree folder ${basename(worktreePath)} cannot name a fork; rename the worktree`,
    )
  }
  const database = `${l.prefix}${name}`
  if (database.length > MAX_PG_IDENTIFIER_LENGTH) {
    throw new Error(
      `worktree folder ${basename(worktreePath)} is too long to name a database; rename the worktree`,
    )
  }
  return {
    name,
    database,
    databaseUrl: databaseUrlForName(l.databaseUrl, database),
    dataDir: join(l.forksDir, name),
  }
}

async function dirExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

// Saves the main checkout's database and data folder as the golden snapshot. Builds the new
// snapshot beside the old one and swaps it in at the end, so a failure keeps the old one.
export async function snapshotGolden(
  config: DevConfig,
): Promise<{ cancelledDownloads: number }> {
  const l = layout(config)
  await assertCanClone(l.dataDir, l.mainRoot)

  const clients = await connectedClients(l.adminUrl, l.sourceDb)
  if (clients.length > 0) {
    throw new Error(
      `refusing to snapshot while ${clients.length} client(s) use ${l.sourceDb}: ${clients.join(', ')}. Stop the main checkout's stack first.`,
    )
  }

  await dropDatabase(l.adminUrl, l.goldenNextDb)
  await copyIdleDatabase(l.adminUrl, l.sourceDb, l.goldenNextDb)
  try {
    const cancelledDownloads = await cancelActiveDownloads(
      databaseUrlForName(l.databaseUrl, l.goldenNextDb),
    )
    await cloneDir(l.dataDir, l.goldenNextDir, { cloneOnly: true })

    await dropDatabase(l.adminUrl, l.goldenDb)
    await renameDatabase(l.adminUrl, l.goldenNextDb, l.goldenDb)
    await rm(l.goldenDir, { recursive: true, force: true })
    await rename(l.goldenNextDir, l.goldenDir)
    return { cancelledDownloads }
  } catch (err) {
    await dropDatabase(l.adminUrl, l.goldenNextDb).catch(() => {})
    await rm(l.goldenNextDir, { recursive: true, force: true })
    throw err
  }
}

async function forkExists(l: Layout, fork: ForkInfo): Promise<boolean> {
  const [hasDb, hasDir] = await Promise.all([
    databaseExists(l.adminUrl, fork.database),
    dirExists(fork.dataDir),
  ])
  return hasDb && hasDir
}

async function dropFork(l: Layout, fork: ForkInfo): Promise<void> {
  await dropDatabase(l.adminUrl, fork.database)
  await rm(fork.dataDir, { recursive: true, force: true })
}

async function assertUniqueName(l: Layout, worktreePath: string) {
  const name = forkName(worktreePath)
  const clash = (await listWorktrees(l.mainRoot)).find(
    (wt) => wt.path !== worktreePath && forkName(wt.path) === name,
  )
  if (clash) {
    throw new Error(
      `worktrees ${worktreePath} and ${clash.path} would share fork ${name}; rename one`,
    )
  }
}

async function createFork(l: Layout, fork: ForkInfo): Promise<void> {
  const [hasGoldenDb, hasGoldenDir] = await Promise.all([
    databaseExists(l.adminUrl, l.goldenDb),
    dirExists(l.goldenDir),
  ])
  if (!hasGoldenDb || !hasGoldenDir) {
    throw new Error('no golden snapshot yet; run lumaflow dev snapshot first')
  }
  await assertCanClone(l.goldenDir, l.forksDir)
  await dropFork(l, fork)
  try {
    await cloneDatabase(l.adminUrl, l.goldenDb, fork.database)
    await cloneDir(l.goldenDir, fork.dataDir, { cloneOnly: true })
  } catch (err) {
    await dropFork(l, fork).catch(() => {})
    throw err
  }
}

// Gives a worktree its own copy of the golden snapshot. Keeps an existing complete copy.
export async function forkWorktree(
  config: DevConfig,
  worktreePath: string,
): Promise<{ fork: ForkInfo; created: boolean }> {
  const l = layout(config)
  const fork = checkedFork(l, worktreePath)
  await assertUniqueName(l, worktreePath)
  if (await forkExists(l, fork)) {
    return { fork, created: false }
  }
  await createFork(l, fork)
  return { fork, created: true }
}

// Replaces a worktree's copy with a fresh one from the golden snapshot.
export async function resetFork(
  config: DevConfig,
  worktreePath: string,
): Promise<ForkInfo> {
  const l = layout(config)
  const fork = checkedFork(l, worktreePath)
  await assertUniqueName(l, worktreePath)
  await createFork(l, fork)
  return fork
}

export async function removeFork(
  config: DevConfig,
  worktreePath: string,
): Promise<ForkInfo> {
  const l = layout(config)
  const fork = checkedFork(l, worktreePath)
  await dropFork(l, fork)
  return fork
}

export interface DevSweepResult {
  readonly droppedDatabases: readonly string[]
  readonly removedDirs: readonly string[]
}

// Removes copies whose worktree git no longer lists. Touches only this prefix's databases and
// the forks folder, never the golden snapshot or flow databases.
export async function sweepForks(config: DevConfig): Promise<DevSweepResult> {
  const l = layout(config)
  const live = new Set(
    (await listWorktrees(l.mainRoot))
      .filter((wt) => !wt.prunable && wt.path !== l.mainRoot)
      .map((wt) => forkName(wt.path)),
  )

  const droppedDatabases: string[] = []
  for (const db of await listManagedDatabases(l.adminUrl, l.prefix)) {
    if (db === l.goldenDb || db === l.goldenNextDb) continue
    if (live.has(db.slice(l.prefix.length))) continue
    await dropDatabase(l.adminUrl, db)
    droppedDatabases.push(db)
  }

  const removedDirs: string[] = []
  let entries: string[] = []
  try {
    entries = await readdir(l.forksDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  for (const entry of entries) {
    if (live.has(entry)) continue
    const dir = join(l.forksDir, entry)
    await rm(dir, { recursive: true, force: true })
    removedDirs.push(dir)
  }

  return { droppedDatabases, removedDirs }
}
