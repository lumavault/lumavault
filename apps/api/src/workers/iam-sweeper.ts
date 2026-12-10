import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import { expireReservations } from '#/services/quotas/index.js'

// Abandoned uploads give their bytes back within this long after their 24-hour expiry.
export const SWEEP_INTERVAL_MS = 15 * 60 * 1000
export const IAM_RESERVATION_SWEEPER_WORKER_ID = 'iam-reservation-sweeper'

export interface Sweeper {
  start(): void
  /** Runs one expiration pass immediately and returns how many reservations expired. */
  runOnce(): Promise<number>
  /** Stops the timer and waits for a sweep in progress to finish. */
  stop(): Promise<void>
}

export function createSweeper(
  ctx: Pick<ModuleContext, 'db'>,
  intervalMs: number = SWEEP_INTERVAL_MS,
  onError: (err: unknown) => void = (err) =>
    log().error({ err }, 'reservation sweep failed'),
  // What each timer tick runs instead of runOnce, so the registry can save scheduled runs.
  scheduledRun?: () => Promise<unknown>,
): Sweeper {
  let timer: NodeJS.Timeout | undefined
  let running: Promise<void> = Promise.resolve()
  const runOnce = (): Promise<number> => {
    const sweep = running.then(() => expireReservations(ctx))
    running = sweep.then(
      () => undefined,
      () => undefined,
    )
    return sweep
  }
  const tick = () => {
    void (scheduledRun ?? runOnce)().catch(onError)
  }
  return {
    start() {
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

let sweeper: Sweeper | undefined

function formatExpiredSummary(expired: number): string {
  if (expired === 0) {
    return 'No expired reservations'
  }
  return expired === 1
    ? 'Expired 1 reservation'
    : `Expired ${expired} reservations`
}

export const module: ApiModule = {
  name: 'iam-sweeper',
  start(ctx) {
    sweeper = createSweeper(ctx, SWEEP_INTERVAL_MS, undefined, () =>
      ctx.workers.runScheduled(ctx, IAM_RESERVATION_SWEEPER_WORKER_ID),
    )
    sweeper.start()
  },
  async stop() {
    await sweeper?.stop()
    sweeper = undefined
  },
  workers: [
    {
      id: IAM_RESERVATION_SWEEPER_WORKER_ID,
      name: 'Upload reservation sweeper',
      description:
        'Expires abandoned upload reservations past their 24-hour deadline and refunds reserved household bytes.',
      schedule: 'Every 15 minutes',
      async run(ctx) {
        const expired = sweeper
          ? await sweeper.runOnce()
          : await expireReservations(ctx)
        return formatExpiredSummary(expired)
      },
    },
  ],
}
