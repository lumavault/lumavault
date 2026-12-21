import { Code, ConnectError } from '@connectrpc/connect'
import { createWorkerRun } from '#/data/iam/worker-run/create-worker-run.js'
import { deleteWorkerRunsBefore } from '#/data/iam/worker-run/delete-worker-run.js'
import {
  getLatestWorkerRuns,
  getWorkerRunHealth,
} from '#/data/iam/worker-run/get-worker-run.js'
import type { WorkerRunRow } from '#/data/iam/worker-run/types.js'
import { log } from '#/lib/logger.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  recordAuditAfter,
  SYSTEM_ACTOR,
  type AuditActor,
} from '#/services/audit/index.js'

import {
  WORKER_RUN_ERROR_MAX_CHARS,
  WORKER_RUN_RETENTION_MS,
} from './constants.js'

export type WorkerRunTrigger = 'scheduled' | 'manual'

export interface WorkerRunOptions {
  ignoreGracePeriod: boolean
  /** A Super-Admin approved one sweep that the Gateway refuses as too large. */
  allowLargeSweep: boolean
  /** Who started the run, recorded in the audit trail and on anything the run removes. */
  actor: AuditActor
  /** Whether the worker's own timer or a Super-Admin started the run. */
  trigger: WorkerRunTrigger
}

export interface WorkerRunRecord {
  status: 'succeeded' | 'failed'
  trigger: WorkerRunTrigger
  summary: string
  startedAt: Date
  finishedAt: Date
  durationMs: number
}

export interface WorkerDefinition {
  id: string
  name: string
  description: string
  schedule: string
  supportsIgnoreGracePeriod?: boolean
  supportsAllowLargeSweep?: boolean
  /** Runs one pass and returns a short plain-text summary of what changed. */
  run(ctx: ModuleContext, options: WorkerRunOptions): Promise<string>
}

export interface WorkerSnapshot {
  id: string
  name: string
  description: string
  schedule: string
  supportsIgnoreGracePeriod: boolean
  supportsAllowLargeSweep: boolean
  running: boolean
  lastRun?: WorkerRunRecord
  lastSuccessAt?: Date
  consecutiveFailures: number
}

export interface WorkerRunResult {
  worker: WorkerSnapshot
  run: WorkerRunRecord
}

export interface WorkerRegistry {
  /** Every registered worker with its latest saved run and failure streak. */
  list(ctx: Pick<ModuleContext, 'db'>): Promise<WorkerSnapshot[]>
  /** Each registered worker's display name, keyed by worker id, without reading Postgres. */
  names(): ReadonlyMap<string, string>
  run(
    ctx: ModuleContext,
    workerId: string,
    options?: Partial<WorkerRunOptions>,
  ): Promise<WorkerRunResult>
  /**
   * Runs a worker from its own timer. Never rejects: a failure is saved and logged, and a
   * tick that finds the worker already running is skipped.
   */
  runScheduled(ctx: ModuleContext, workerId: string): Promise<void>
}

interface WorkerEntry {
  def: WorkerDefinition
  running: boolean
}

function rowToRecord(row: WorkerRunRow): WorkerRunRecord {
  return {
    status: row.status,
    trigger: row.trigger,
    summary: row.summary,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    durationMs: Math.max(0, row.finishedAt.getTime() - row.startedAt.getTime()),
  }
}

function errorSummary(err: unknown): string {
  let text = 'worker run failed'
  if (err instanceof ConnectError) {
    text = err.rawMessage || err.message
  } else if (err instanceof Error && err.message.trim()) {
    text = err.message.trim()
  }
  return text.slice(0, WORKER_RUN_ERROR_MAX_CHARS)
}

/**
 * Keeps the server's registered workers, runs them one at a time each, and saves every run,
 * scheduled or manual, to the worker run history.
 */
export function createWorkerRegistry(
  definitions: readonly WorkerDefinition[],
  now: () => Date = () => new Date(),
): WorkerRegistry {
  const ordered: WorkerEntry[] = []
  const byId = new Map<string, WorkerEntry>()
  for (const def of definitions) {
    if (byId.has(def.id)) {
      throw new Error(`worker ${def.id} is registered twice`)
    }
    const entry: WorkerEntry = { def, running: false }
    ordered.push(entry)
    byId.set(def.id, entry)
  }

  const names = new Map(ordered.map((e) => [e.def.id, e.def.name]))

  async function list(ctx: Pick<ModuleContext, 'db'>) {
    const [latest, health] = await Promise.all([
      getLatestWorkerRuns(ctx.db),
      getWorkerRunHealth(ctx.db),
    ])
    return ordered.map((entry): WorkerSnapshot => {
      const last = latest.get(entry.def.id)
      const h = health.get(entry.def.id)
      return {
        id: entry.def.id,
        name: entry.def.name,
        description: entry.def.description,
        schedule: entry.def.schedule,
        supportsIgnoreGracePeriod: Boolean(entry.def.supportsIgnoreGracePeriod),
        supportsAllowLargeSweep: Boolean(entry.def.supportsAllowLargeSweep),
        running: entry.running,
        lastRun: last ? rowToRecord(last) : undefined,
        lastSuccessAt: h?.lastSuccessAt ?? undefined,
        consecutiveFailures: h?.consecutiveFailures ?? 0,
      }
    })
  }

  // A failed save is logged, not thrown, so the run's own result still reaches the caller.
  async function save(
    ctx: Pick<ModuleContext, 'db'>,
    workerId: string,
    run: WorkerRunRecord,
    actor: AuditActor,
  ): Promise<void> {
    try {
      await createWorkerRun(ctx.db, {
        workerId,
        trigger: run.trigger,
        status: run.status,
        summary: run.summary,
        actorUserId: actor.actorUserId,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
      })
      await deleteWorkerRunsBefore(
        ctx.db,
        workerId,
        new Date(run.startedAt.getTime() - WORKER_RUN_RETENTION_MS),
      )
    } catch (err) {
      log().error({ err, worker_id: workerId }, 'worker run failed to save')
    }
  }

  async function run(
    ctx: ModuleContext,
    workerId: string,
    options?: Partial<WorkerRunOptions>,
  ): Promise<WorkerRunResult> {
    const entry = byId.get(workerId)
    if (!entry) {
      throw new ConnectError(`unknown worker ${workerId}`, Code.NotFound)
    }
    const ignoreGracePeriod = Boolean(options?.ignoreGracePeriod)
    const allowLargeSweep = Boolean(options?.allowLargeSweep)
    const actor = options?.actor ?? SYSTEM_ACTOR
    const trigger = options?.trigger ?? 'manual'
    if (ignoreGracePeriod && !entry.def.supportsIgnoreGracePeriod) {
      throw new ConnectError(
        `worker ${workerId} does not support ignore_grace_period`,
        Code.InvalidArgument,
      )
    }
    if (allowLargeSweep && !entry.def.supportsAllowLargeSweep) {
      throw new ConnectError(
        `worker ${workerId} does not support allow_large_sweep`,
        Code.InvalidArgument,
      )
    }
    // An approved sweep keeps the default grace period, so it never deletes a fresh upload.
    if (allowLargeSweep && ignoreGracePeriod) {
      throw new ConnectError(
        'allow_large_sweep cannot be combined with ignore_grace_period',
        Code.InvalidArgument,
      )
    }
    if (entry.running) {
      throw new ConnectError(
        `worker ${workerId} is already running`,
        Code.FailedPrecondition,
      )
    }

    const startedAt = now()
    entry.running = true
    let summary: string
    let failure: unknown
    let failed = false
    try {
      summary = await entry.def.run(ctx, {
        ignoreGracePeriod,
        allowLargeSweep,
        actor,
        trigger,
      })
    } catch (err) {
      failed = true
      failure = err
      summary = errorSummary(err)
    }
    const finishedAt = now()
    entry.running = false
    const record: WorkerRunRecord = {
      status: failed ? 'failed' : 'succeeded',
      trigger,
      summary,
      startedAt,
      finishedAt,
      durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
    }
    await save(ctx, workerId, record, actor)
    // Scheduled runs live only in the run history; a manual run is a privileged action. It is
    // audited whether it succeeded or not, since it may have deleted things before failing.
    if (trigger === 'manual') {
      await recordAuditAfter(ctx.db, actor, {
        action: 'worker.run',
        targetType: 'worker',
        targetId: workerId,
        after: {
          ignoreGracePeriod,
          ...(allowLargeSweep && { largeSweepApproved: true }),
          status: record.status,
          summary,
        },
      })
    }
    if (failed) {
      if (failure instanceof ConnectError) {
        throw failure
      }
      throw new ConnectError(summary, Code.Internal)
    }
    const worker = (await list(ctx)).find((w) => w.id === workerId)!
    return { worker, run: record }
  }

  return {
    list,
    names: () => names,
    run,
    async runScheduled(ctx, workerId) {
      if (byId.get(workerId)?.running) {
        return
      }
      try {
        await run(ctx, workerId, { trigger: 'scheduled' })
      } catch (err) {
        log().error({ err, worker_id: workerId }, 'scheduled worker failed')
      }
    },
  }
}
