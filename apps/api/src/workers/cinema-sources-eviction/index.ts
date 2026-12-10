import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import type { AuditActor } from '#/services/audit/index.js'

import { EVICTION_INTERVAL_MS } from './constants.js'
import {
  evictColdFiles,
  type EvictionSweepOptions,
  type EvictionSweepSummary,
} from './evict.js'

export {
  EVICTION_INTERVAL_MS,
  EVICTION_START_PERCENT,
  EVICTION_STOP_PERCENT,
} from './constants.js'
export {
  evictColdFiles,
  evictionShouldStart,
  type EvictionSweepOptions,
  type EvictionSweepSummary,
} from './evict.js'
export {
  evictionHardBlock,
  fairShareOverages,
  keepScore,
  rankEvictionCandidates,
  type EvictionCandidate,
  type EvictionHardBlock,
  type KeepScore,
} from './rank.js'

export interface EvictionWorker {
  start(): void
  /**
   * Runs one pass immediately and resolves when it finishes. A pass already running is joined,
   * and its evictions keep the actor that started it.
   */
  runOnce(actor?: AuditActor): Promise<EvictionSweepSummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface EvictionWorkerOptions extends Omit<
  EvictionSweepOptions,
  'shouldStop' | 'actor'
> {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
}

/** Creates a periodic worker that keeps the shared Cinema library under its cap. */
export function createEvictionWorker(
  ctx: ModuleContext,
  options: EvictionWorkerOptions = {},
): EvictionWorker {
  const intervalMs = options.intervalMs ?? EVICTION_INTERVAL_MS
  const onError =
    options.onError ??
    ((err: unknown) => log().error({ err }, 'cinema eviction sweep failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<EvictionSweepSummary> | null = null

  function runOnce(actor?: AuditActor): Promise<EvictionSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = evictColdFiles(ctx, {
      ...options,
      actor,
      shouldStop: () => stopped,
      onError,
    }).finally(() => {
      if (inFlight === sweep) {
        inFlight = null
      }
    })
    inFlight = sweep
    return sweep
  }

  function scheduleLoop(): void {
    if (stopped) {
      return
    }
    void (options.scheduledRun ?? runOnce)()
      .catch(onError)
      .finally(() => {
        if (stopped) {
          return
        }
        timer = setTimeout(scheduleLoop, intervalMs)
        timer.unref()
      })
  }

  return {
    start() {
      if (started) {
        return
      }
      started = true
      stopped = false
      scheduleLoop()
    },
    runOnce,
    async stop() {
      started = false
      stopped = true
      clearTimeout(timer)
      timer = undefined
      if (inFlight) {
        await inFlight.catch(() => undefined)
      }
    },
  }
}

export const CINEMA_SOURCES_EVICTION_WORKER_ID = 'cinema-sources-eviction'

const GIB = 1024n ** 3n

function formatGib(bytes: bigint): string {
  return `${(Number((bytes * 10n) / GIB) / 10).toFixed(1)} GiB`
}

/** The worker's run summary for the Portal's Workers page. */
export function formatEvictionSummary(summary: EvictionSweepSummary): string {
  const cap = summary.capBytes
  if (cap === null) {
    return 'No cap set'
  }
  const usage =
    cap === 0n
      ? `${formatGib(summary.usedBytesAfter)} used of a 0 GiB cap`
      : `library at ${(summary.usedBytesAfter * 100n) / cap}% of cap`
  const parts: string[] = []
  if (summary.evicted > 0) {
    const files = summary.evicted === 1 ? 'file' : 'files'
    parts.push(
      `Evicted ${summary.evicted} ${files}, freed ${formatGib(summary.freedBytes)}`,
    )
  } else {
    parts.push('Nothing evicted')
  }
  if (summary.skipped > 0) parts.push(`skipped ${summary.skipped}`)
  if (summary.failed > 0) parts.push(`failed ${summary.failed}`)
  parts.push(usage)
  return parts.join(', ')
}

let worker: EvictionWorker | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-sources-eviction',
  start(ctx) {
    worker = createEvictionWorker(ctx, {
      scheduledRun: () =>
        ctx.workers.runScheduled(ctx, CINEMA_SOURCES_EVICTION_WORKER_ID),
    })
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_SOURCES_EVICTION_WORKER_ID,
      name: 'Cinema library eviction',
      description:
        'When the shared Cinema library passes 90% of its cap, deletes the stored files with the lowest keep score, skipping any in use, until it is under 80%. Catalog entries, art, and watch progress stay.',
      schedule: 'Every 5 minutes',
      async run(ctx, { actor }) {
        const summary = worker
          ? await worker.runOnce(actor)
          : await evictColdFiles(ctx, { actor })
        return formatEvictionSummary(summary)
      },
    },
  ],
}
