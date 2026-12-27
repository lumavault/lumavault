import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { REDOWNLOAD_INTERVAL_MS } from './constants.js'
import {
  redownloadOldFiles,
  type RedownloadSweepOptions,
  type RedownloadSweepSummary,
} from './sweep.js'

export {
  REDOWNLOAD_ACTIVE_CAP,
  REDOWNLOAD_BATCH_SIZE,
  REDOWNLOAD_INTERVAL_MS,
  REDOWNLOAD_SHOW_CAP,
} from './constants.js'
export {
  redownloadOldFiles,
  type RedownloadSweepOptions,
  type RedownloadSweepSummary,
} from './sweep.js'

export interface RedownloadWorker {
  start(): void
  /** Runs one pass immediately and resolves when it finishes. */
  runOnce(): Promise<RedownloadSweepSummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface RedownloadWorkerOptions extends Omit<
  RedownloadSweepOptions,
  'shouldStop'
> {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
}

/** Creates a periodic worker that re-downloads files made by an older conversion rule. */
export function createRedownloadWorker(
  ctx: ModuleContext,
  options: RedownloadWorkerOptions = {},
): RedownloadWorker {
  const intervalMs = options.intervalMs ?? REDOWNLOAD_INTERVAL_MS
  const onError =
    options.onError ??
    ((err: unknown) => log().error({ err }, 'cinema re-download sweep failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<RedownloadSweepSummary> | null = null

  function runOnce(): Promise<RedownloadSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = redownloadOldFiles(ctx, {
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

export const CINEMA_SOURCES_REDOWNLOAD_WORKER_ID = 'cinema-sources-redownload'

/** The worker's run summary for the Portal's Workers page. */
export function formatRedownloadSummary(
  summary: RedownloadSweepSummary,
): string {
  const plural = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`
  const parts = [
    `Queued ${plural(summary.queued, 're-download', 're-downloads')}`,
  ]
  if (summary.unavailable > 0) {
    parts.push(`${summary.unavailable} with no release at their quality`)
  }
  if (summary.failed > 0) {
    parts.push(`${plural(summary.failed, 'file', 'files')} failed`)
  }
  if (summary.waiting > 0) parts.push(`${summary.waiting} waiting on sources`)
  if (summary.errors > 0) parts.push(`${summary.errors} errors`)
  return parts.join(', ')
}

let worker: RedownloadWorker | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-sources-redownload',
  start(ctx) {
    worker = createRedownloadWorker(ctx, {
      scheduledRun: () =>
        ctx.workers.runScheduled(ctx, CINEMA_SOURCES_REDOWNLOAD_WORKER_ID),
    })
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_SOURCES_REDOWNLOAD_WORKER_ID,
      name: 'Cinema re-downloads',
      description:
        'Downloads every title stored by an older conversion rule again, at its stored quality or better, keeping up to 6 queued or running and at most 2 from one show. A title with no release at that quality is marked failed and keeps playing its current file.',
      schedule: 'Every 5 minutes',
      async run(ctx) {
        const summary = worker
          ? await worker.runOnce()
          : await redownloadOldFiles(ctx)
        return formatRedownloadSummary(summary)
      },
    },
  ],
}
