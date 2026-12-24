import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import { REDOWNLOAD_ACTIVE_CAP } from '#/workers/cinema-sources-redownload/index.js'

import { COPY_BACKFILL_INTERVAL_MS } from './constants.js'
import { backfillCopies, type CopyBackfillSummary } from './sweep.js'

export {
  COPY_BACKFILL_BATCH_SIZE,
  COPY_BACKFILL_SHOW_MISS_CAP,
} from './constants.js'
export { backfillCopies } from './sweep.js'

export const CINEMA_SOURCES_COPY_BACKFILL_WORKER_ID =
  'cinema-sources-copy-backfill'

interface CopyBackfillWorker {
  start(): void
  /** Runs one pass immediately, or joins the one in flight. */
  runOnce(): Promise<CopyBackfillSummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

/** Creates the periodic worker. The registry runs its scheduled passes, so it can save them. */
function createCopyBackfillWorker(ctx: ModuleContext): CopyBackfillWorker {
  const onError = (err: unknown) =>
    log().error({ err }, 'cinema copy backfill failed')
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  let inFlight: Promise<CopyBackfillSummary> | null = null

  function runOnce(): Promise<CopyBackfillSummary> {
    inFlight ??= backfillCopies(ctx, {
      shouldStop: () => stopped,
      onError,
    }).finally(() => {
      inFlight = null
    })
    return inFlight
  }

  function scheduleLoop(): void {
    void ctx.workers
      .runScheduled(ctx, CINEMA_SOURCES_COPY_BACKFILL_WORKER_ID)
      .catch(onError)
      .finally(() => {
        if (!stopped) {
          timer = setTimeout(scheduleLoop, COPY_BACKFILL_INTERVAL_MS)
          timer.unref()
        }
      })
  }

  return {
    start: scheduleLoop,
    runOnce,
    async stop() {
      stopped = true
      clearTimeout(timer)
      await inFlight?.catch(() => undefined)
    },
  }
}

/** The worker's run summary for the Portal's Workers page. */
function formatCopyBackfillSummary(summary: CopyBackfillSummary): string {
  if (summary.busy) {
    return `Already ${REDOWNLOAD_ACTIVE_CAP} re-downloads queued or running`
  }
  const parts = [
    `Queued ${summary.queued} ${summary.queued === 1 ? 're-download' : 're-downloads'}`,
  ]
  if (summary.full) {
    parts.push('the next title would start eviction')
  }
  if (summary.unavailable > 0) {
    parts.push(`${summary.unavailable} with no release at their quality`)
  }
  if (summary.waiting > 0) parts.push(`${summary.waiting} waiting on sources`)
  if (summary.errors > 0) parts.push(`${summary.errors} errors`)
  return parts.join(', ')
}

let worker: CopyBackfillWorker | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-sources-copy-backfill',
  start(ctx) {
    worker = createCopyBackfillWorker(ctx)
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_SOURCES_COPY_BACKFILL_WORKER_ID,
      name: 'Cinema copy backfill',
      description:
        'Downloads stored titles that lack quality copies again, so the downloader can make them, while fewer than 6 re-downloads of any kind are queued or running and at most 2 are from one show. HEVC and AV1 titles go first, then the newest, with 4K remuxes last in each group. It stops before the library would start eviction. Each title is downloaded for its copies only once.',
      schedule: 'Every 5 minutes',
      async run(ctx) {
        return formatCopyBackfillSummary(
          await (worker?.runOnce() ?? backfillCopies(ctx)),
        )
      },
    },
  ],
}
