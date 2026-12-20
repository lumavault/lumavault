import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import {
  checkTitleAvailability,
  type TitleAvailabilityOptions,
  type TitleAvailabilitySummary,
} from './check.js'
import { TITLE_AVAILABILITY_INTERVAL_MS } from './constants.js'

export {
  RECHECK_NO_MS,
  RECHECK_YES_MS,
  RETRY_UNKNOWN_MS,
  TITLE_AVAILABILITY_BATCH_SIZE,
  TITLE_AVAILABILITY_INTERVAL_MS,
} from './constants.js'
export {
  checkTitleAvailability,
  type TitleAvailabilityOptions,
  type TitleAvailabilitySummary,
} from './check.js'

export interface TitleAvailabilityWorker {
  start(): void
  /** Runs one pass immediately and resolves when it finishes. */
  runOnce(): Promise<TitleAvailabilitySummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface TitleAvailabilityWorkerOptions extends Omit<
  TitleAvailabilityOptions,
  'shouldStop'
> {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
}

/** Creates a periodic worker that keeps stored title availability answers current. */
export function createTitleAvailabilityWorker(
  ctx: ModuleContext,
  options: TitleAvailabilityWorkerOptions = {},
): TitleAvailabilityWorker {
  const intervalMs = options.intervalMs ?? TITLE_AVAILABILITY_INTERVAL_MS
  const onError =
    options.onError ??
    ((err: unknown) =>
      log().error({ err }, 'cinema title availability check failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<TitleAvailabilitySummary> | null = null

  function runOnce(): Promise<TitleAvailabilitySummary> {
    if (inFlight) {
      return inFlight
    }
    const pass = checkTitleAvailability(ctx, {
      ...options,
      shouldStop: () => stopped,
      onError,
    }).finally(() => {
      if (inFlight === pass) {
        inFlight = null
      }
    })
    inFlight = pass
    return pass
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

export const CINEMA_SOURCES_TITLE_AVAILABILITY_WORKER_ID =
  'cinema-sources-title-availability'

/** The worker's run summary for the Portal's Workers page. */
export function formatTitleAvailabilitySummary(
  summary: TitleAvailabilitySummary,
): string {
  if (summary.noSources) {
    return 'No source enabled'
  }
  const checked = summary.yes + summary.no + summary.unknown
  if (checked === 0) {
    return 'No titles due'
  }
  return `Checked ${checked} ${checked === 1 ? 'title' : 'titles'}: ${summary.yes} available, ${summary.no} not available, ${summary.unknown} unknown`
}

let worker: TitleAvailabilityWorker | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-sources-title-availability',
  start(ctx) {
    worker = createTitleAvailabilityWorker(ctx, {
      scheduledRun: () =>
        ctx.workers.runScheduled(
          ctx,
          CINEMA_SOURCES_TITLE_AVAILABILITY_WORKER_ID,
        ),
    })
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_SOURCES_TITLE_AVAILABILITY_WORKER_ID,
      name: 'Cinema title availability',
      description:
        'Checks whether any source can provide similar titles outside the library, so Home and More like this offer only those. Rechecks a yes after 7 days, a no after a day, and a failed check after an hour. Does not change source health.',
      schedule: 'Every minute',
      async run(ctx) {
        const summary = worker
          ? await worker.runOnce()
          : await checkTitleAvailability(ctx)
        return formatTitleAvailabilitySummary(summary)
      },
    },
  ],
}
