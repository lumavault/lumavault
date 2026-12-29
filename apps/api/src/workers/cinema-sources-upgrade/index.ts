import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { UPGRADE_INTERVAL_MS } from './constants.js'
import {
  upgradeLowCopies,
  type UpgradeSweepOptions,
  type UpgradeSweepSummary,
} from './sweep.js'

export {
  MISSING_AUDIO_ACTIVE_CAP,
  MISSING_AUDIO_MAX_AGE_MS,
  RELEASE_BATCH_SIZE,
  UPGRADE_BATCH_SIZE,
  UPGRADE_CHECK_INTERVAL_MS,
  UPGRADE_INTERVAL_MS,
  UPGRADE_JOB_PRIORITY,
  UPGRADE_MAX_FILE_AGE_MS,
} from './constants.js'
export {
  upgradeLowCopies,
  type UpgradeSweepOptions,
  type UpgradeSweepSummary,
} from './sweep.js'

export interface UpgradeWorker {
  start(): void
  /** Runs one pass immediately and resolves when it finishes. */
  runOnce(): Promise<UpgradeSweepSummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface UpgradeWorkerOptions extends Omit<
  UpgradeSweepOptions,
  'shouldStop'
> {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
}

/** Creates a periodic worker that upgrades low stored copies and frees replaced ones. */
export function createUpgradeWorker(
  ctx: ModuleContext,
  options: UpgradeWorkerOptions = {},
): UpgradeWorker {
  const intervalMs = options.intervalMs ?? UPGRADE_INTERVAL_MS
  const onError =
    options.onError ??
    ((err: unknown) => log().error({ err }, 'cinema upgrade sweep failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<UpgradeSweepSummary> | null = null

  function runOnce(): Promise<UpgradeSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = upgradeLowCopies(ctx, {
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

export const CINEMA_SOURCES_UPGRADE_WORKER_ID = 'cinema-sources-upgrade'

/** The worker's run summary for the Portal's Workers page. */
export function formatUpgradeSummary(summary: UpgradeSweepSummary): string {
  const plural = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`
  const parts = [
    summary.released > 0
      ? `Released ${plural(summary.released, 'old copy object', 'old copy objects')}`
      : 'Nothing released',
  ]
  if (summary.paused) {
    parts.push('upgrades paused at the eviction threshold')
  } else {
    parts.push(
      `checked ${plural(summary.checked, 'file', 'files')}`,
      `queued ${plural(summary.queued, 'upgrade', 'upgrades')}`,
    )
  }
  if (summary.queuedAudio > 0) {
    parts.push(
      `queued ${plural(summary.queuedAudio, 'copy', 'copies')} with a missing language`,
    )
  }
  if (summary.waiting > 0) parts.push(`${summary.waiting} waiting on sources`)
  if (summary.failed > 0) parts.push(`failed ${summary.failed}`)
  return parts.join(', ')
}

let worker: UpgradeWorker | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-sources-upgrade',
  start(ctx) {
    worker = createUpgradeWorker(ctx, {
      scheduledRun: () =>
        ctx.workers.runScheduled(ctx, CINEMA_SOURCES_UPGRADE_WORKER_ID),
    })
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_SOURCES_UPGRADE_WORKER_ID,
      name: 'Cinema quality upgrades',
      description:
        'Queues a better copy for downloaded titles stored below the upgrade preset and added in the last 180 days, checking each at most daily. Also queues a copy with a missing audio language, for 90 days after a title was added or its language was set. Pauses while the library is at the eviction threshold. Also deletes replaced copies once their links have expired.',
      schedule: 'Every 10 minutes',
      async run(ctx) {
        const summary = worker
          ? await worker.runOnce()
          : await upgradeLowCopies(ctx)
        return formatUpgradeSummary(summary)
      },
    },
  ],
}
