import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export {
  attachVirtualAuthenticator,
  captureBrowserState,
  dehydrateOrigins,
  hydrateOrigins,
  restoreBrowserState,
  rewriteBrowserStateOrigins,
} from './fork/browser'
export { DB_PREFIX, DEFAULT_STATE_DIR_NAME } from './fork/constants'
export { cloneDir, writeJsonAtomic } from './fork/fs'
export {
  isPidAlive,
  listCheckpointManifests,
  pruneCheckpoints,
  sweepOrphans,
} from './fork/lease'
export { createForkManager } from './fork/manager'
export type { ForkManager, ForkManagerOptions } from './fork/manager'
export {
  cloneDatabase,
  createDatabase,
  databaseUrlForName,
  drainDatabase,
  dropDatabase,
  generateDatabaseName,
  listManagedDatabases,
} from './fork/postgres'
export {
  allocatePorts,
  spawnService,
  stopServices,
  waitForHttpOk,
} from './fork/process'
export type { SpawnServiceOptions } from './fork/process'
export type {
  BranchDatabase,
  BranchRuntimeContext,
  BrowserStateSnapshot,
  CheckpointManifest,
  DatabaseSpec,
  HookFn,
  LeaseKind,
  LeaseRecord,
  LoadedCheckpoint,
  ManagedService,
  PlaywrightStorageState,
  PruneResult,
  RestoreBrowserOptions,
  RestoredBrowserSession,
  RunningBranch,
  SaveCheckpointOptions,
  StackDefinition,
  StartedStack,
  SweepResult,
  VirtualAuthenticatorCredential,
  VirtualAuthenticatorHandle,
  VirtualAuthenticatorSnapshot,
} from './fork/types'

export interface FlowTree {
  readonly flows: readonly unknown[]
}

export interface CliIo {
  stdout: (line: string) => void
  stderr: (line: string) => void
}

const DEFAULT_IO: CliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
}

const USAGE = 'usage: lumaflow <run|ui> <entry-file>'

export function defineFlowTree(tree: FlowTree): FlowTree {
  return tree
}

function isFlowTree(value: unknown): value is FlowTree {
  return (
    typeof value === 'object' &&
    value !== null &&
    'flows' in value &&
    Array.isArray((value as { flows: unknown }).flows)
  )
}

export async function loadFlowTree(
  entryPath: string,
  cwd: string = process.cwd(),
): Promise<FlowTree> {
  const fullPath = resolve(cwd, entryPath)
  const mod: unknown = await import(pathToFileURL(fullPath).href)
  const exported =
    typeof mod === 'object' && mod !== null && 'default' in mod
      ? (mod as { default: unknown }).default
      : mod
  if (!isFlowTree(exported)) {
    throw new Error(
      `flow entrypoint ${entryPath} must default-export a flow tree created with defineFlowTree`,
    )
  }
  return exported
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  cwd: string = process.cwd(),
): Promise<number> {
  const [command, entryPath] = argv
  if (!command || !entryPath || (command !== 'run' && command !== 'ui')) {
    io.stderr(USAGE)
    return 1
  }

  let tree: FlowTree
  try {
    tree = await loadFlowTree(entryPath, cwd)
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  if (command === 'ui') {
    io.stderr('lumaflow ui is not implemented yet')
    return 1
  }

  if (tree.flows.length === 0) {
    io.stdout('lumaflow: 0 flows to run')
    return 0
  }

  io.stderr('lumaflow runner is not implemented yet')
  return 1
}
