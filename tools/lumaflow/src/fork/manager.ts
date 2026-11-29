import { randomBytes } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { captureBrowserState } from './browser'
import {
  assertCheckpointId,
  readCheckpoint,
  writeCheckpoint,
} from './checkpoint'
import { DB_PREFIX } from './constants'
import { cloneDir } from './fs'
import {
  branchesDir,
  checkpointsDir,
  createLease,
  pruneCheckpoints,
  removeLease,
  saveLease,
  sweepOrphans,
} from './lease'
import {
  cloneDatabase,
  createDatabase,
  databaseUrlForName,
  drainDatabase,
  dropDatabase,
  generateDatabaseName,
} from './postgres'
import { allocatePorts, stopServices } from './process'
import type {
  BranchDatabase,
  BranchRuntimeContext,
  BrowserStateSnapshot,
  CheckpointManifest,
  HookFn,
  LeaseKind,
  LeaseRecord,
  LoadedCheckpoint,
  ManagedService,
  PruneResult,
  RunningBranch,
  SaveCheckpointOptions,
  StackDefinition,
  SweepResult,
} from './types'

function defaultOrigins(
  ports: Readonly<Record<string, number>>,
): Record<string, string> {
  const origins: Record<string, string> = {}
  for (const [name, port] of Object.entries(ports)) {
    origins[name] = `http://localhost:${port}`
  }
  return origins
}

async function runHooks(hooks: readonly HookFn[]): Promise<void> {
  const errors: unknown[] = []
  for (let i = hooks.length - 1; i >= 0; i--) {
    const hook = hooks[i]
    if (!hook) continue
    try {
      await hook()
    } catch (err) {
      errors.push(err)
    }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) {
    throw new AggregateError(errors, 'one or more branch hooks failed')
  }
}

interface InternalBranch<THandles> {
  readonly branch: RunningBranch<THandles>
  readonly rootDir: string
  readonly services: readonly ManagedService[]
  readonly cleanupHooks: HookFn[]
  readonly beforeCheckpointHooks: HookFn[]
  readonly leasedParentCheckpointId?: string
  servicesStopped: boolean
  promotedToCheckpoint: boolean
  tornDown: boolean
}

export interface ForkManagerOptions<THandles = Record<string, unknown>> {
  readonly stateDir: string
  readonly stack: StackDefinition<THandles>
  readonly leaseKind?: LeaseKind
  readonly sweepOnStart?: boolean
  readonly installSignalHandlers?: boolean
  readonly dbPrefix?: string
}

export interface ForkManager<THandles = Record<string, unknown>> {
  readonly leaseId: string
  readonly sweepResult?: SweepResult
  initRootCheckpoint(checkpointId?: string): Promise<CheckpointManifest>
  readCheckpoint(checkpointId: string): Promise<LoadedCheckpoint>
  fork(
    checkpointId: string,
    options?: { readonly leaseParent?: boolean },
  ): Promise<RunningBranch<THandles>>
  saveCheckpoint(
    branch: RunningBranch<THandles>,
    options: SaveCheckpointOptions,
  ): Promise<CheckpointManifest>
  teardownBranch(branch: RunningBranch<THandles>): Promise<void>
  pruneSupersededCheckpoints(
    keepCheckpointIds: ReadonlySet<string>,
  ): Promise<PruneResult>
  close(): Promise<void>
}

export async function createForkManager<THandles = Record<string, unknown>>(
  options: ForkManagerOptions<THandles>,
): Promise<ForkManager<THandles>> {
  const { stateDir, stack } = options
  const dbSpecs = stack.databases ?? []
  const dirNames = stack.dirs ?? []
  const portNames = stack.ports ?? []
  const dbPrefix = options.dbPrefix ?? DB_PREFIX

  if (dbSpecs.length > 0 && !stack.adminDatabaseUrl) {
    throw new Error(
      'stack.adminDatabaseUrl is required when stack.databases is non-empty',
    )
  }

  let sweepResult: SweepResult | undefined
  if (options.sweepOnStart !== false) {
    sweepResult = await sweepOrphans({
      stateDir,
      adminDatabaseUrl: stack.adminDatabaseUrl,
      dbPrefix,
    })
  }

  let lease: LeaseRecord = await createLease(
    stateDir,
    options.leaseKind ?? 'run',
  )
  const leasedCheckpointCounts = new Map<string, number>()
  const leasedDatabases = new Set<string>()
  const leasedDirs = new Set<string>()
  let leaseWriteChain = Promise.resolve()

  const addCheckpointLease = (id: string) => {
    leasedCheckpointCounts.set(id, (leasedCheckpointCounts.get(id) ?? 0) + 1)
  }

  const releaseCheckpointLease = (id: string) => {
    const next = (leasedCheckpointCounts.get(id) ?? 0) - 1
    if (next <= 0) leasedCheckpointCounts.delete(id)
    else leasedCheckpointCounts.set(id, next)
  }

  const persistLease = (): Promise<void> => {
    leaseWriteChain = leaseWriteChain.then(() => {
      lease = {
        ...lease,
        checkpoints: [...leasedCheckpointCounts.keys()],
        databases: [...leasedDatabases],
        dirs: [...leasedDirs],
      }
      return saveLease(stateDir, lease)
    })
    return leaseWriteChain
  }

  const activeBranches = new Map<string, InternalBranch<THandles>>()

  const initRootCheckpoint = async (
    checkpointId = 'root',
  ): Promise<CheckpointManifest> => {
    assertCheckpointId(checkpointId)
    const databases: Record<string, string> = {}
    const createdDbs: string[] = []
    try {
      for (const spec of dbSpecs) {
        const dbName = generateDatabaseName(dbPrefix)
        leasedDatabases.add(dbName)
        await persistLease()
        await createDatabase(stack.adminDatabaseUrl!, dbName)
        createdDbs.push(dbName)
        if (spec.init) {
          await spec.init(databaseUrlForName(stack.adminDatabaseUrl!, dbName))
          await drainDatabase(stack.adminDatabaseUrl!, dbName)
        }
        databases[spec.name] = dbName
      }
      const manifest = await writeCheckpoint({
        stateDir,
        id: checkpointId,
        parentId: null,
        databases,
        emptyDirNames: dirNames,
      })
      addCheckpointLease(checkpointId)
      for (const dbName of createdDbs) leasedDatabases.delete(dbName)
      await persistLease()
      return manifest
    } catch (err) {
      for (const dbName of createdDbs) {
        await dropDatabase(stack.adminDatabaseUrl!, dbName).catch(() => {})
        leasedDatabases.delete(dbName)
      }
      await rm(join(checkpointsDir(stateDir), checkpointId), {
        recursive: true,
        force: true,
      }).catch(() => {})
      await persistLease().catch(() => {})
      throw err
    }
  }

  const teardownInternal = async (
    entry: InternalBranch<THandles>,
  ): Promise<void> => {
    if (entry.tornDown) return
    entry.tornDown = true
    activeBranches.delete(entry.branch.id)

    const errors: unknown[] = []
    await runHooks(entry.cleanupHooks).catch((err) => errors.push(err))
    if (!entry.servicesStopped) {
      entry.servicesStopped = true
      await stopServices(entry.services).catch((err) => errors.push(err))
    }
    if (!entry.promotedToCheckpoint && stack.adminDatabaseUrl) {
      for (const db of Object.values(entry.branch.databases)) {
        await dropDatabase(stack.adminDatabaseUrl, db.name).catch((err) =>
          errors.push(err),
        )
        leasedDatabases.delete(db.name)
      }
    }
    await rm(entry.rootDir, { recursive: true, force: true }).catch((err) =>
      errors.push(err),
    )
    leasedDirs.delete(entry.rootDir)
    if (entry.leasedParentCheckpointId) {
      releaseCheckpointLease(entry.leasedParentCheckpointId)
    }
    await persistLease().catch((err) => errors.push(err))

    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) {
      throw new AggregateError(errors, 'errors during branch teardown')
    }
  }

  const fork = async (
    checkpointId: string,
    forkOptions: { readonly leaseParent?: boolean } = {},
  ): Promise<RunningBranch<THandles>> => {
    const { manifest } = await readCheckpoint(stateDir, checkpointId)
    const branchId = `b-${randomBytes(6).toString('hex')}`
    const rootDir = join(branchesDir(stateDir), branchId)

    const allocatedDbs: Record<string, BranchDatabase> = {}
    const createdDbNames: string[] = []
    const dirs: Record<string, string> = {}
    const cleanupHooks: HookFn[] = []
    const beforeCheckpointHooks: HookFn[] = []

    if (forkOptions.leaseParent) addCheckpointLease(checkpointId)
    leasedDirs.add(rootDir)
    await persistLease()

    try {
      const ports = await allocatePorts(portNames)
      const origins = stack.origins
        ? stack.origins(ports)
        : defaultOrigins(ports)

      for (const spec of dbSpecs) {
        const sourceDb = manifest.databases[spec.name]
        if (!sourceDb) {
          throw new Error(
            `checkpoint ${checkpointId} is missing database ${spec.name}`,
          )
        }
        const targetDb = generateDatabaseName(dbPrefix)
        leasedDatabases.add(targetDb)
        await persistLease()
        await cloneDatabase(stack.adminDatabaseUrl!, sourceDb, targetDb)
        createdDbNames.push(targetDb)
        allocatedDbs[spec.name] = {
          name: targetDb,
          url: databaseUrlForName(stack.adminDatabaseUrl!, targetDb),
        }
      }

      await mkdir(rootDir, { recursive: true })
      for (const dirName of dirNames) {
        const srcDir = manifest.dirs[dirName]
        const destDir = join(rootDir, 'dirs', dirName)
        if (srcDir) await cloneDir(srcDir, destDir)
        else await mkdir(destDir, { recursive: true })
        dirs[dirName] = destDir
      }

      const runtimeCtx: BranchRuntimeContext = {
        branchId,
        ports,
        origins,
        databases: allocatedDbs,
        dirs,
        addCleanup: (fn) => cleanupHooks.push(fn),
        addBeforeCheckpoint: (fn) => beforeCheckpointHooks.push(fn),
      }
      const started = await stack.start(runtimeCtx)

      const branch: RunningBranch<THandles> = {
        id: branchId,
        parentCheckpointId: checkpointId,
        ports,
        origins,
        databases: allocatedDbs,
        dirs,
        handles: started.handles,
        addCleanup: (fn) => cleanupHooks.push(fn),
        addBeforeCheckpoint: (fn) => beforeCheckpointHooks.push(fn),
      }
      activeBranches.set(branchId, {
        branch,
        rootDir,
        services: started.services,
        cleanupHooks,
        beforeCheckpointHooks,
        leasedParentCheckpointId: forkOptions.leaseParent
          ? checkpointId
          : undefined,
        servicesStopped: false,
        promotedToCheckpoint: false,
        tornDown: false,
      })
      return branch
    } catch (err) {
      await runHooks(cleanupHooks).catch(() => {})
      for (const dbName of createdDbNames) {
        await dropDatabase(stack.adminDatabaseUrl!, dbName).catch(() => {})
        leasedDatabases.delete(dbName)
      }
      await rm(rootDir, { recursive: true, force: true }).catch(() => {})
      leasedDirs.delete(rootDir)
      if (forkOptions.leaseParent) releaseCheckpointLease(checkpointId)
      await persistLease().catch(() => {})
      throw err
    }
  }

  // Pinned checkpoint order:
  // 1) run beforeCheckpoint hooks and capture browser state
  // 2) close browser context so HTTP requests and retries stop
  // 3) SIGTERM branch services and wait for clean exit
  // 4) drain lingering Postgres backends on branch databases
  // 5) copy data folders and write checkpoint manifest atomically
  const saveCheckpoint = async (
    branch: RunningBranch<THandles>,
    saveOptions: SaveCheckpointOptions,
  ): Promise<CheckpointManifest> => {
    assertCheckpointId(saveOptions.id)
    const entry = activeBranches.get(branch.id)
    if (!entry || entry.tornDown) {
      throw new Error(`branch ${branch.id} is not active`)
    }

    try {
      await runHooks(entry.beforeCheckpointHooks)

      let browserState: BrowserStateSnapshot | undefined
      if (saveOptions.context && saveOptions.page) {
        browserState = await captureBrowserState(
          saveOptions.context,
          saveOptions.page,
          branch.origins,
          saveOptions.authenticator,
        )
      }
      if (saveOptions.context) {
        await saveOptions.context.close()
      }

      entry.servicesStopped = true
      await stopServices(entry.services)
      await runHooks(entry.cleanupHooks)
      entry.cleanupHooks.length = 0

      if (stack.adminDatabaseUrl) {
        for (const db of Object.values(branch.databases)) {
          await drainDatabase(stack.adminDatabaseUrl, db.name)
        }
      }

      const databases: Record<string, string> = {}
      for (const [name, db] of Object.entries(branch.databases)) {
        databases[name] = db.name
      }
      const manifest = await writeCheckpoint({
        stateDir,
        id: saveOptions.id,
        parentId: branch.parentCheckpointId,
        databases,
        sourceDirs: branch.dirs,
        browserState,
      })

      // Mark branch DBs promoted so teardown preserves them for the saved checkpoint.
      entry.promotedToCheckpoint = true
      addCheckpointLease(saveOptions.id)
      for (const dbName of Object.values(databases)) {
        leasedDatabases.delete(dbName)
      }
      await persistLease()
      await teardownInternal(entry)
      return manifest
    } catch (err) {
      await rm(join(checkpointsDir(stateDir), saveOptions.id), {
        recursive: true,
        force: true,
      }).catch(() => {})
      await teardownInternal(entry).catch(() => {})
      throw err
    }
  }

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    detachSignals()
    const branches = [...activeBranches.values()]
    await Promise.allSettled(branches.map((entry) => teardownInternal(entry)))
    await leaseWriteChain.catch(() => {})
    await removeLease(stateDir, lease.id)
  }

  let signalHandled = false
  const onSignal = (signal: NodeJS.Signals) => {
    if (signalHandled) return
    signalHandled = true
    void close().finally(() => {
      process.kill(process.pid, signal)
    })
  }

  const detachSignals = () => {
    if (options.installSignalHandlers === false) return
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }

  if (options.installSignalHandlers !== false) {
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
  }

  return {
    leaseId: lease.id,
    ...(sweepResult ? { sweepResult } : {}),
    initRootCheckpoint,
    readCheckpoint: (checkpointId) => readCheckpoint(stateDir, checkpointId),
    fork,
    saveCheckpoint,
    teardownBranch: async (branch) => {
      const entry = activeBranches.get(branch.id)
      if (!entry) return
      await teardownInternal(entry)
    },
    pruneSupersededCheckpoints: async (keepCheckpointIds) => {
      const result = await pruneCheckpoints({
        stateDir,
        adminDatabaseUrl: stack.adminDatabaseUrl,
        keepCheckpointIds,
        excludeLeaseId: lease.id,
      })
      for (const prunedId of result.prunedCheckpoints) {
        leasedCheckpointCounts.delete(prunedId)
      }
      await persistLease()
      return result
    },
    close,
  }
}
