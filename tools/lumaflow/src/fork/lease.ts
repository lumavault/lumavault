import { randomBytes } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { CHECKPOINT_MANIFEST_FILE, DB_PREFIX, STATE_SUBDIRS } from './constants'
import { writeJsonAtomic } from './fs'
import { dropDatabase, listManagedDatabases } from './postgres'
import type {
  CheckpointManifest,
  LeaseKind,
  LeaseRecord,
  PruneResult,
  SweepResult,
} from './types'

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM means the process exists under another user; ESRCH means it is gone.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function leasesDir(stateDir: string): string {
  return join(stateDir, STATE_SUBDIRS.leases)
}

export function checkpointsDir(stateDir: string): string {
  return join(stateDir, STATE_SUBDIRS.checkpoints)
}

export function branchesDir(stateDir: string): string {
  return join(stateDir, STATE_SUBDIRS.branches)
}

export function leaseFilePath(stateDir: string, leaseId: string): string {
  return join(leasesDir(stateDir), `${leaseId}.json`)
}

export async function createLease(
  stateDir: string,
  kind: LeaseKind,
  pid = process.pid,
): Promise<LeaseRecord> {
  const record: LeaseRecord = {
    id: `${kind}-${pid}-${randomBytes(6).toString('hex')}`,
    pid,
    kind,
    createdAt: new Date().toISOString(),
    checkpoints: [],
    databases: [],
    dirs: [],
  }
  await writeJsonAtomic(leaseFilePath(stateDir, record.id), record)
  return record
}

export async function saveLease(
  stateDir: string,
  record: LeaseRecord,
): Promise<void> {
  await writeJsonAtomic(leaseFilePath(stateDir, record.id), record)
}

export async function removeLease(
  stateDir: string,
  leaseId: string,
): Promise<void> {
  await rm(leaseFilePath(stateDir, leaseId), { force: true })
}

export async function readLeases(
  stateDir: string,
  checkPidAlive: (pid: number) => boolean = isPidAlive,
): Promise<{ alive: LeaseRecord[]; stale: LeaseRecord[] }> {
  const dir = leasesDir(stateDir)
  let files: string[]
  try {
    files = await readdir(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { alive: [], stale: [] }
    }
    throw err
  }

  const alive: LeaseRecord[] = []
  const stale: LeaseRecord[] = []
  for (const file of files) {
    if (!file.endsWith('.json') || file.startsWith('.tmp-')) continue
    try {
      const raw = await readFile(join(dir, file), 'utf8')
      const parsed = JSON.parse(raw) as LeaseRecord
      if (checkPidAlive(parsed.pid)) {
        alive.push(parsed)
      } else {
        stale.push(parsed)
      }
    } catch {
      // Remove unreadable or corrupted lease files on the next sweep.
      await rm(join(dir, file), { force: true })
    }
  }
  return { alive, stale }
}

export async function listCheckpointManifests(
  stateDir: string,
): Promise<CheckpointManifest[]> {
  const root = checkpointsDir(stateDir)
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw err
  }

  const manifests: CheckpointManifest[] = []
  for (const entry of entries) {
    if (entry.startsWith('.tmp-')) continue
    const manifestPath = join(root, entry, CHECKPOINT_MANIFEST_FILE)
    try {
      const raw = await readFile(manifestPath, 'utf8')
      manifests.push(JSON.parse(raw) as CheckpointManifest)
    } catch {
      // Ignore incomplete checkpoint folders without a valid manifest.
    }
  }
  return manifests
}

// Removes leases owned by dead PIDs and drops orphaned branch folders and databases
// that belong neither to an active lease nor to a retained checkpoint manifest.
export async function sweepOrphans(options: {
  readonly stateDir: string
  readonly adminDatabaseUrl?: string
  readonly dbPrefix?: string
  readonly isAlive?: (pid: number) => boolean
}): Promise<SweepResult> {
  const { alive, stale } = await readLeases(options.stateDir, options.isAlive)
  const removedLeases: string[] = []
  for (const lease of stale) {
    await removeLease(options.stateDir, lease.id)
    removedLeases.push(lease.id)
  }

  const manifests = await listCheckpointManifests(options.stateDir)
  const protectedDbs = new Set<string>()
  const protectedDirs = new Set<string>()

  for (const lease of alive) {
    for (const db of lease.databases) protectedDbs.add(db)
    for (const dir of lease.dirs) protectedDirs.add(dir)
  }
  for (const manifest of manifests) {
    for (const db of Object.values(manifest.databases)) {
      protectedDbs.add(db)
    }
  }

  const removedDirs: string[] = []
  const branchRoot = branchesDir(options.stateDir)
  try {
    for (const entry of await readdir(branchRoot)) {
      const fullPath = join(branchRoot, entry)
      if (!protectedDirs.has(fullPath)) {
        await rm(fullPath, { recursive: true, force: true })
        removedDirs.push(fullPath)
      }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }

  const droppedDatabases: string[] = []
  if (options.adminDatabaseUrl) {
    const existingDbs = await listManagedDatabases(
      options.adminDatabaseUrl,
      options.dbPrefix ?? DB_PREFIX,
    )
    for (const db of existingDbs) {
      if (!protectedDbs.has(db)) {
        await dropDatabase(options.adminDatabaseUrl, db)
        droppedDatabases.push(db)
      }
    }
  }

  return { removedLeases, droppedDatabases, removedDirs }
}

// Prunes checkpoints outside keepCheckpointIds while preserving any checkpoint currently
// leased by a live process such as an open live replay session.
export async function pruneCheckpoints(options: {
  readonly stateDir: string
  readonly adminDatabaseUrl?: string
  readonly keepCheckpointIds: ReadonlySet<string>
  readonly excludeLeaseId?: string
  readonly isAlive?: (pid: number) => boolean
}): Promise<PruneResult> {
  const { alive } = await readLeases(options.stateDir, options.isAlive)
  const leasedCheckpoints = new Set<string>()
  for (const lease of alive) {
    if (options.excludeLeaseId && lease.id === options.excludeLeaseId) {
      continue
    }
    for (const checkpointId of lease.checkpoints) {
      leasedCheckpoints.add(checkpointId)
    }
  }

  const manifests = await listCheckpointManifests(options.stateDir)
  const prunedCheckpoints: string[] = []
  const skippedLeasedCheckpoints: string[] = []
  const droppedDatabases: string[] = []

  for (const manifest of manifests) {
    if (options.keepCheckpointIds.has(manifest.id)) {
      continue
    }
    if (leasedCheckpoints.has(manifest.id)) {
      skippedLeasedCheckpoints.push(manifest.id)
      continue
    }
    if (options.adminDatabaseUrl) {
      for (const db of Object.values(manifest.databases)) {
        await dropDatabase(options.adminDatabaseUrl, db)
        droppedDatabases.push(db)
      }
    }
    await rm(join(checkpointsDir(options.stateDir), manifest.id), {
      recursive: true,
      force: true,
    })
    prunedCheckpoints.push(manifest.id)
  }

  return { prunedCheckpoints, skippedLeasedCheckpoints, droppedDatabases }
}
