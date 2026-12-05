import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { UNCLAIMED_SWEEP_INTERVAL_MS } from './constants.js'
import {
  deleteUnclaimedCinemaObjects,
  type UnclaimedSweepSummary,
} from './sweep.js'

export {
  UNCLAIMED_GRACE_MS,
  UNCLAIMED_SWEEP_INTERVAL_MS,
} from './constants.js'
export {
  deleteUnclaimedCinemaObjects,
  type UnclaimedSweepSummary,
} from './sweep.js'

export const CINEMA_SOURCES_UNCLAIMED_WORKER_ID = 'cinema-sources-unclaimed'

const logError = (err: unknown) =>
  console.error('unclaimed cinema object sweep failed', err)

export interface UnclaimedSweeper {
  start(): void
  /** Runs one pass after any pass in progress and resolves with its summary. */
  runOnce(): Promise<UnclaimedSweepSummary>
  /** Stops the timer and waits for a pass in progress to finish. */
  stop(): Promise<void>
}

export function createUnclaimedSweeper(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  intervalMs: number = UNCLAIMED_SWEEP_INTERVAL_MS,
): UnclaimedSweeper {
  let timer: NodeJS.Timeout | undefined
  let running: Promise<unknown> = Promise.resolve()
  const runOnce = () => {
    const pass = running.then(() =>
      deleteUnclaimedCinemaObjects(ctx, { onError: logError }),
    )
    running = pass.catch(() => undefined)
    return pass
  }
  return {
    start() {
      const tick = () => void runOnce().catch(logError)
      tick()
      timer = setInterval(tick, intervalMs)
      timer.unref()
    },
    runOnce,
    async stop() {
      clearInterval(timer)
      await running
    },
  }
}

/** The worker's run summary for the Portal's Workers page. */
export function formatUnclaimedSummary(summary: UnclaimedSweepSummary): string {
  const deleted =
    summary.deleted === 0
      ? 'No unclaimed objects deleted'
      : summary.deleted === 1
        ? 'Deleted 1 unclaimed object'
        : `Deleted ${summary.deleted} unclaimed objects`
  return summary.failed > 0 ? `${deleted}, failed ${summary.failed}` : deleted
}

let sweeper: UnclaimedSweeper | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-sources-unclaimed',
  start(ctx) {
    sweeper = createUnclaimedSweeper(ctx)
    sweeper.start()
  },
  async stop() {
    await sweeper?.stop()
    sweeper = undefined
  },
  workers: [
    {
      id: CINEMA_SOURCES_UNCLAIMED_WORKER_ID,
      name: 'Unclaimed Cinema object sweep',
      description:
        'Deletes Cinema objects on the Gateway that no library file, subtitle, or art claims after 24 hours, such as a download committed just before the downloader crashed. Storage chunk GC then frees their chunks.',
      schedule: 'Every 1 hour (24h grace period)',
      async run(ctx) {
        const summary = sweeper
          ? await sweeper.runOnce()
          : await deleteUnclaimedCinemaObjects(ctx, { onError: logError })
        return formatUnclaimedSummary(summary)
      },
    },
  ],
}
