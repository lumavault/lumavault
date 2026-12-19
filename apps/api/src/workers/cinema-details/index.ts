import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { DETAILS_BATCH_SIZE, DETAILS_INTERVAL_MS } from './constants.js'
import {
  fetchDueCinemaDetails,
  type DetailsSweepOptions,
  type DetailsSweepSummary,
} from './sweep.js'

export { DETAILS_BATCH_SIZE, DETAILS_INTERVAL_MS } from './constants.js'
export {
  fetchDueCinemaDetails,
  type DetailsSweepOptions,
  type DetailsSweepSummary,
} from './sweep.js'

export interface CinemaDetailsWorker {
  start(): void
  /** Runs one details pass immediately and resolves when it finishes. */
  runOnce(): Promise<DetailsSweepSummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface CinemaDetailsWorkerOptions extends Omit<
  DetailsSweepOptions,
  'shouldStop'
> {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
}

/** Creates a periodic worker that keeps every Cinema title's TMDB details stored and fresh. */
export function createCinemaDetailsWorker(
  ctx: Pick<ModuleContext, 'db' | 'config' | 'tmdb'>,
  options: CinemaDetailsWorkerOptions = {},
): CinemaDetailsWorker {
  const intervalMs = options.intervalMs ?? DETAILS_INTERVAL_MS
  const batchSize = options.batchSize ?? DETAILS_BATCH_SIZE
  const onError =
    options.onError ??
    ((err: unknown) => log().error({ err }, 'cinema details sweep failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<DetailsSweepSummary> | null = null

  function runOnce(): Promise<DetailsSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = fetchDueCinemaDetails(ctx, {
      ...options,
      batchSize,
      shouldStop: () => stopped,
      onError,
    })
      .catch((err): DetailsSweepSummary => {
        onError(err)
        return {
          fetched: 0,
          failed: 0,
          stoppedByTmdb: false,
          notConfigured: false,
        }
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

export const CINEMA_DETAILS_WORKER_ID = 'cinema-details'

let worker: CinemaDetailsWorker | undefined

function formatDetailsSummary(summary: DetailsSweepSummary): string {
  if (summary.notConfigured) {
    return 'Skipped: no TMDB API key set'
  }
  const parts: string[] = []
  if (summary.fetched > 0) parts.push(`fetched ${summary.fetched}`)
  if (summary.failed > 0) parts.push(`failed ${summary.failed}`)
  if (parts.length === 0) {
    return summary.stoppedByTmdb
      ? 'Stopped on TMDB rate limit or outage'
      : 'No titles due'
  }
  const text = parts.join(', ')
  const titled = text.charAt(0).toUpperCase() + text.slice(1)
  return summary.stoppedByTmdb
    ? `${titled} (stopped on TMDB rate limit or outage)`
    : titled
}

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-details',
  start(ctx) {
    worker = createCinemaDetailsWorker(ctx, {
      scheduledRun: () =>
        ctx.workers.runScheduled(ctx, CINEMA_DETAILS_WORKER_ID),
    })
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_DETAILS_WORKER_ID,
      name: 'Cinema title details',
      description: `Fetches genres, age rating, score, cast, trailers and similar titles from TMDB for titles that have none or are due a refresh, up to ${DETAILS_BATCH_SIZE} per run.`,
      schedule: 'Every 30 seconds',
      async run(ctx) {
        const summary = worker
          ? await worker.runOnce()
          : await fetchDueCinemaDetails(ctx)
        return formatDetailsSummary(summary)
      },
    },
  ],
}
