import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { UPCOMING_INTERVAL_MS } from './constants.js'
import {
  sweepUpcomingSeries,
  type UpcomingSweepOptions,
  type UpcomingSweepSummary,
} from './sweep.js'

export {
  ENDED_STATUSES,
  UPCOMING_ENDED_READ_EVERY_MS,
  UPCOMING_INTERVAL_MS,
  UPCOMING_READ_EVERY_MS,
} from './constants.js'
export {
  readUpcomingSeries,
  sweepUpcomingSeries,
  type UpcomingSeriesRead,
  type UpcomingSweepOptions,
  type UpcomingSweepSummary,
} from './sweep.js'

export interface UpcomingWorker {
  start(): void
  /** Runs one pass immediately and resolves when it finishes. */
  runOnce(): Promise<UpcomingSweepSummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface UpcomingWorkerOptions extends Omit<
  UpcomingSweepOptions,
  'shouldStop'
> {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
}

const EMPTY_SUMMARY: UpcomingSweepSummary = {
  read: 0,
  removed: 0,
  moved: 0,
  dropped: 0,
  failed: 0,
  stoppedByTmdb: false,
  notConfigured: false,
}

/** Creates a periodic worker that keeps every followed series' upcoming episodes stored. */
export function createUpcomingWorker(
  ctx: Pick<ModuleContext, 'db' | 'config' | 'tmdb'>,
  options: UpcomingWorkerOptions = {},
): UpcomingWorker {
  const intervalMs = options.intervalMs ?? UPCOMING_INTERVAL_MS
  const onError =
    options.onError ??
    ((err: unknown) => log().error({ err }, 'cinema upcoming sweep failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<UpcomingSweepSummary> | null = null

  function runOnce(): Promise<UpcomingSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = sweepUpcomingSeries(ctx, {
      ...options,
      shouldStop: () => stopped,
      onError,
    })
      .catch((err): UpcomingSweepSummary => {
        onError(err)
        return { ...EMPTY_SUMMARY, failed: 1 }
      })
      .finally(() => {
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
    void (options.scheduledRun ?? runOnce)().finally(() => {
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
        await inFlight
      }
    },
  }
}

export const CINEMA_SOURCES_UPCOMING_WORKER_ID = 'cinema-sources-upcoming'

let worker: UpcomingWorker | undefined

export function formatUpcomingSummary(summary: UpcomingSweepSummary): string {
  if (summary.notConfigured) {
    return 'Skipped: no TMDB API key set'
  }
  const parts: string[] = []
  if (summary.read > 0) parts.push(`read ${summary.read}`)
  if (summary.removed > 0) parts.push(`removed ${summary.removed}`)
  if (summary.moved > 0) parts.push(`moved ${summary.moved} jobs`)
  if (summary.dropped > 0) parts.push(`ended ${summary.dropped} jobs`)
  if (summary.failed > 0) parts.push(`failed ${summary.failed}`)
  if (parts.length === 0) {
    return summary.stoppedByTmdb
      ? 'Stopped on TMDB rate limit or outage'
      : 'No series due'
  }
  const text = parts.join(', ')
  const titled = text.charAt(0).toUpperCase() + text.slice(1)
  return summary.stoppedByTmdb
    ? `${titled} (stopped on TMDB rate limit or outage)`
    : titled
}

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-sources-upcoming',
  start(ctx) {
    worker = createUpcomingWorker(ctx, {
      scheduledRun: () =>
        ctx.workers.runScheduled(ctx, CINEMA_SOURCES_UPCOMING_WORKER_ID),
    })
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_SOURCES_UPCOMING_WORKER_ID,
      name: 'Cinema upcoming episodes',
      description:
        'Reads every library and My List series from TMDB once a day, or once a week when it has ended, stores its announced episodes, and moves or ends waiting download jobs to match.',
      schedule: 'Every hour',
      async run(ctx) {
        const summary = worker
          ? await worker.runOnce()
          : await sweepUpcomingSeries(ctx)
        return formatUpcomingSummary(summary)
      },
    },
  ],
}
