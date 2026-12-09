import { Code, ConnectError } from '@connectrpc/connect'
import type { ModuleContext } from '#/server/modules.js'
import {
  recordAuditAfter,
  SYSTEM_ACTOR,
  type AuditActor,
} from '#/services/audit/index.js'

export interface WorkerRunOptions {
  ignoreGracePeriod: boolean
  /** Who started the run, recorded in the audit trail and on anything the run removes. */
  actor: AuditActor
}

export interface WorkerRunRecord {
  status: 'succeeded' | 'failed'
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
  /** Runs one pass and returns a short plain-text summary of what changed. */
  run(ctx: ModuleContext, options: WorkerRunOptions): Promise<string>
}

export interface WorkerSnapshot {
  id: string
  name: string
  description: string
  schedule: string
  supportsIgnoreGracePeriod: boolean
  running: boolean
  lastRun?: WorkerRunRecord
}

export interface WorkerRunResult {
  worker: WorkerSnapshot
  run: WorkerRunRecord
}

export interface WorkerRegistry {
  list(): WorkerSnapshot[]
  run(
    ctx: ModuleContext,
    workerId: string,
    options?: Partial<WorkerRunOptions>,
  ): Promise<WorkerRunResult>
}

interface WorkerEntry {
  def: WorkerDefinition
  running: boolean
  lastRun?: WorkerRunRecord
}

function toSnapshot(entry: WorkerEntry): WorkerSnapshot {
  return {
    id: entry.def.id,
    name: entry.def.name,
    description: entry.def.description,
    schedule: entry.def.schedule,
    supportsIgnoreGracePeriod: Boolean(entry.def.supportsIgnoreGracePeriod),
    running: entry.running,
    lastRun: entry.lastRun ? { ...entry.lastRun } : undefined,
  }
}

function errorSummary(err: unknown): string {
  if (err instanceof ConnectError) {
    return err.rawMessage || err.message
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim()
  }
  return 'worker run failed'
}

/**
 * Keeps the server's registered on-demand workers and their latest in-memory run results.
 * Rejects duplicate IDs at startup and serializes manual runs per worker.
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

  return {
    list() {
      return ordered.map(toSnapshot)
    },
    async run(ctx, workerId, options) {
      const entry = byId.get(workerId)
      if (!entry) {
        throw new ConnectError(`unknown worker ${workerId}`, Code.NotFound)
      }
      const ignoreGracePeriod = Boolean(options?.ignoreGracePeriod)
      const actor = options?.actor ?? SYSTEM_ACTOR
      if (ignoreGracePeriod && !entry.def.supportsIgnoreGracePeriod) {
        throw new ConnectError(
          `worker ${workerId} does not support ignore_grace_period`,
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
      // A run that started is audited whether it succeeded or not, since it may have deleted
      // things before failing. It deletes outside any one transaction, so the row comes after.
      const audit = (run: WorkerRunRecord) =>
        recordAuditAfter(ctx.db, actor, {
          action: 'worker.run',
          targetType: 'worker',
          targetId: workerId,
          after: {
            ignoreGracePeriod,
            status: run.status,
            summary: run.summary,
          },
        })
      try {
        const summary = await entry.def.run(ctx, { ignoreGracePeriod, actor })
        const finishedAt = now()
        const run: WorkerRunRecord = {
          status: 'succeeded',
          summary,
          startedAt,
          finishedAt,
          durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
        }
        entry.lastRun = run
        entry.running = false
        await audit(run)
        return { worker: toSnapshot(entry), run: { ...run } }
      } catch (err) {
        const finishedAt = now()
        entry.lastRun = {
          status: 'failed',
          summary: errorSummary(err),
          startedAt,
          finishedAt,
          durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
        }
        entry.running = false
        await audit(entry.lastRun)
        if (err instanceof ConnectError) {
          throw err
        }
        throw new ConnectError(errorSummary(err), Code.Internal)
      }
    },
  }
}
