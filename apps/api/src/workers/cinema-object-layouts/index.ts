import { log } from '#/lib/logger.js'
import type { ReadObjectRange } from '#/routers/cinema/hls-bmff.js'
import { createGatewayRangeReader } from '#/routers/cinema/hls.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { LAYOUT_SWEEP_INTERVAL_MS } from './constants.js'
import { saveMissingObjectLayouts, type LayoutSweepSummary } from './sweep.js'

export {
  LAYOUT_SWEEP_BATCH_SIZE,
  LAYOUT_SWEEP_INTERVAL_MS,
} from './constants.js'
export { saveMissingObjectLayouts, type LayoutSweepSummary } from './sweep.js'

export const CINEMA_OBJECT_LAYOUTS_WORKER_ID = 'cinema-object-layouts'

const logError = (err: unknown) =>
  log().error({ err }, 'cinema object layout sweep failed')

export interface LayoutSweeper {
  start(): void
  /** Runs one pass after any pass in progress and resolves with its summary. */
  runOnce(): Promise<LayoutSweepSummary>
  /** Stops the timer and waits for a pass in progress to finish. */
  stop(): Promise<void>
}

export function createLayoutSweeper(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  readRange: ReadObjectRange,
  intervalMs: number = LAYOUT_SWEEP_INTERVAL_MS,
  // What each timer tick runs instead of runOnce, so the registry can save scheduled runs.
  scheduledRun?: () => Promise<unknown>,
): LayoutSweeper {
  let timer: NodeJS.Timeout | undefined
  let running: Promise<unknown> = Promise.resolve()
  const runOnce = () => {
    const pass = running.then(() =>
      saveMissingObjectLayouts(ctx, readRange, { onError: logError }),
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
export function formatLayoutSummary(summary: LayoutSweepSummary): string {
  const parts = [
    summary.saved === 1 ? 'Saved 1 layout' : `Saved ${summary.saved} layouts`,
  ]
  if (summary.failed > 0) {
    parts.push(`failed ${summary.failed}`)
  }
  if (summary.pruned > 0) {
    parts.push(`deleted ${summary.pruned} of released objects`)
  }
  return parts.join(', ')
}

let sweeper: LayoutSweeper | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-object-layouts',
  start(ctx) {
    sweeper = createLayoutSweeper(
      ctx,
      createGatewayRangeReader(ctx),
      LAYOUT_SWEEP_INTERVAL_MS,
      () => ctx.workers.runScheduled(ctx, CINEMA_OBJECT_LAYOUTS_WORKER_ID),
    )
    sweeper.start()
  },
  async stop() {
    await sweeper?.stop()
    sweeper = undefined
  },
  workers: [
    {
      id: CINEMA_OBJECT_LAYOUTS_WORKER_ID,
      name: 'Cinema object layouts',
      description:
        'Saves the fragment layout of each stored HLS video and audio file, so playlists build without reading the Gateway, and deletes layouts of released files.',
      schedule: 'Every 30 seconds',
      async run(ctx) {
        const summary = sweeper
          ? await sweeper.runOnce()
          : await saveMissingObjectLayouts(ctx, createGatewayRangeReader(ctx), {
              onError: logError,
            })
        return formatLayoutSummary(summary)
      },
    },
  ],
}
