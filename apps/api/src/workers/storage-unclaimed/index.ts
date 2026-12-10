import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { UNCLAIMED_SWEEP_INTERVAL_MS } from './constants.js'
import { deleteUnclaimedObjects, type UnclaimedSweepSummary } from './sweep.js'

export { UNCLAIMED_GRACE_MS, UNCLAIMED_SWEEP_INTERVAL_MS } from './constants.js'
export { deleteUnclaimedObjects, type UnclaimedSweepSummary } from './sweep.js'

export const STORAGE_UNCLAIMED_WORKER_ID = 'storage-unclaimed'

const logError = (err: unknown) =>
  log().error({ err }, 'unclaimed object sweep failed')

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
  // What each timer tick runs instead of runOnce, so the registry can save scheduled runs.
  scheduledRun?: () => Promise<unknown>,
): UnclaimedSweeper {
  let timer: NodeJS.Timeout | undefined
  let running: Promise<unknown> = Promise.resolve()
  const runOnce = () => {
    const pass = running.then(() =>
      deleteUnclaimedObjects(ctx, { onError: logError }),
    )
    running = pass.catch(() => undefined)
    return pass
  }
  return {
    start() {
      const tick = () => void (scheduledRun ?? runOnce)().catch(logError)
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
  name: 'storage-unclaimed',
  start(ctx) {
    sweeper = createUnclaimedSweeper(ctx, UNCLAIMED_SWEEP_INTERVAL_MS, () =>
      ctx.workers.runScheduled(ctx, STORAGE_UNCLAIMED_WORKER_ID),
    )
    sweeper.start()
  },
  async stop() {
    await sweeper?.stop()
    sweeper = undefined
  },
  workers: [
    {
      id: STORAGE_UNCLAIMED_WORKER_ID,
      name: 'Unclaimed object sweep',
      description:
        'Deletes Gateway objects in every app that no one pays for 48 hours after they were committed, such as an upload that was never finished or an object whose delete failed when it was released. Storage chunk GC then frees their chunks.',
      schedule: 'Every 1 hour (48h grace period)',
      async run(ctx) {
        const summary = sweeper
          ? await sweeper.runOnce()
          : await deleteUnclaimedObjects(ctx, { onError: logError })
        return formatUnclaimedSummary(summary)
      },
    },
  ],
}
