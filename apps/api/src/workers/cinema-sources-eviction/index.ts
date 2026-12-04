import type { ApiModule, ModuleContext } from '#/server/modules.js'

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
  NEXT_UP_WINDOW_MS,
  PARTLY_WATCHED_WINDOW_MS,
  RECENT_PLAYBACK_WINDOW_MS,
  RECENTLY_ADDED_WINDOW_MS,
} from './constants.js'
export {
  evictColdFiles,
  evictionShouldStart,
  type EvictionSweepOptions,
  type EvictionSweepSummary,
} from './evict.js'
export {
  evictionProtection,
  rankEvictionCandidates,
  type EvictionCandidate,
  type EvictionProtection,
} from './rank.js'

export interface EvictionWorker {
  start(): void
  /** Runs one pass immediately and resolves when it finishes. */
  runOnce(): Promise<EvictionSweepSummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface EvictionWorkerOptions extends Omit<
  EvictionSweepOptions,
  'shouldStop'
> {
  intervalMs?: number
}

/** Creates a periodic worker that keeps the shared Cinema library under its cap. */
export function createEvictionWorker(
  ctx: ModuleContext,
  options: EvictionWorkerOptions = {},
): EvictionWorker {
  const intervalMs = options.intervalMs ?? EVICTION_INTERVAL_MS
  const onError =
    options.onError ??
    ((err: unknown) => console.error('cinema eviction sweep failed', err))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<EvictionSweepSummary> | null = null

  function runOnce(): Promise<EvictionSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = evictColdFiles(ctx, {
      ...options,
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
    void runOnce()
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
    worker = createEvictionWorker(ctx)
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
        'When the shared Cinema library passes 90% of its cap, deletes the stored files of the coldest unprotected titles until it is under 80%. Catalog entries, art, and watch progress stay.',
      schedule: 'Every 5 minutes',
      async run(ctx) {
        const summary = worker
          ? await worker.runOnce()
          : await evictColdFiles(ctx)
        return formatEvictionSummary(summary)
      },
    },
  ],
}
