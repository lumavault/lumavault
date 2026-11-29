import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { BROWSER_STATE_FILE, CHECKPOINT_MANIFEST_FILE } from './constants'
import { cloneDir, writeJsonAtomic } from './fs'
import { checkpointsDir } from './lease'
import type {
  BrowserStateSnapshot,
  CheckpointManifest,
  LoadedCheckpoint,
} from './types'

const CHECKPOINT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/

export function assertCheckpointId(id: string): void {
  if (!CHECKPOINT_ID_PATTERN.test(id)) {
    throw new Error(`invalid checkpoint id: ${id}`)
  }
}

export async function readCheckpoint(
  stateDir: string,
  checkpointId: string,
): Promise<LoadedCheckpoint> {
  assertCheckpointId(checkpointId)
  const dir = join(checkpointsDir(stateDir), checkpointId)
  const rawManifest = await readFile(
    join(dir, CHECKPOINT_MANIFEST_FILE),
    'utf8',
  )
  const manifest = JSON.parse(rawManifest) as CheckpointManifest
  let browserState: BrowserStateSnapshot | undefined
  if (manifest.hasBrowserState) {
    const rawBrowser = await readFile(join(dir, BROWSER_STATE_FILE), 'utf8')
    browserState = JSON.parse(rawBrowser) as BrowserStateSnapshot
  }
  return { manifest, ...(browserState ? { browserState } : {}) }
}

export async function writeCheckpoint(options: {
  readonly stateDir: string
  readonly id: string
  readonly parentId: string | null
  readonly databases: Readonly<Record<string, string>>
  readonly sourceDirs?: Readonly<Record<string, string>>
  readonly emptyDirNames?: readonly string[]
  readonly browserState?: BrowserStateSnapshot
}): Promise<CheckpointManifest> {
  assertCheckpointId(options.id)
  const checkpointRoot = join(checkpointsDir(options.stateDir), options.id)
  await rm(checkpointRoot, { recursive: true, force: true })

  const dirs: Record<string, string> = {}
  if (options.sourceDirs) {
    for (const [dirName, srcDir] of Object.entries(options.sourceDirs)) {
      const destDir = join(checkpointRoot, 'dirs', dirName)
      await cloneDir(srcDir, destDir)
      dirs[dirName] = destDir
    }
  }
  if (options.emptyDirNames) {
    for (const dirName of options.emptyDirNames) {
      const destDir = join(checkpointRoot, 'dirs', dirName)
      await mkdir(destDir, { recursive: true })
      dirs[dirName] = destDir
    }
  }

  if (options.browserState) {
    await writeJsonAtomic(
      join(checkpointRoot, BROWSER_STATE_FILE),
      options.browserState,
    )
  }

  const manifest: CheckpointManifest = {
    id: options.id,
    parentId: options.parentId,
    createdAt: new Date().toISOString(),
    databases: { ...options.databases },
    dirs,
    hasBrowserState: options.browserState !== undefined,
  }
  await writeJsonAtomic(
    join(checkpointRoot, CHECKPOINT_MANIFEST_FILE),
    manifest,
  )
  return manifest
}
