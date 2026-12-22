import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { CANDIDATE_INTERVAL_MS } from './constants.js'
import {
  chooseCandidatesForQueuedJobs,
  type CandidateSweepOptions,
  type CandidateSweepSummary,
} from './sweep.js'

export {
  CANDIDATE_BATCH_SIZE,
  CANDIDATE_INTERVAL_MS,
  EPISODE_GONE_REASON,
  NO_ACCEPTABLE_CANDIDATE_REASON,
  NO_LOOKUP_REASON,
} from './constants.js'
export {
  chooseCandidatesForJob,
  chooseCandidatesForQueuedJobs,
  type CandidateSweepOptions,
  type CandidateSweepSummary,
} from './sweep.js'

export interface CandidateWorker {
  start(): void
  /** Runs one pass immediately and resolves when it finishes. */
  runOnce(): Promise<CandidateSweepSummary>
  /** Stops scheduling passes and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface CandidateWorkerOptions extends Omit<
  CandidateSweepOptions,
  'shouldStop'
> {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
}

const EMPTY_SUMMARY: CandidateSweepSummary = {
  requeued: 0,
  ranked: 0,
  unavailable: 0,
  waiting: 0,
  failed: 0,
}

/** Creates a periodic worker that gives queued download jobs ranked candidates. */
export function createCandidateWorker(
  ctx: ModuleContext,
  options: CandidateWorkerOptions = {},
): CandidateWorker {
  const intervalMs = options.intervalMs ?? CANDIDATE_INTERVAL_MS
  const onError =
    options.onError ??
    ((err: unknown) => log().error({ err }, 'cinema candidate sweep failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<CandidateSweepSummary> | null = null

  function runOnce(): Promise<CandidateSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = chooseCandidatesForQueuedJobs(ctx, {
      ...options,
      shouldStop: () => stopped,
      onError,
    })
      .catch((err): CandidateSweepSummary => {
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

export const CINEMA_SOURCES_JOBS_WORKER_ID = 'cinema-sources-jobs'

let worker: CandidateWorker | undefined

function formatCandidateSummary(summary: CandidateSweepSummary): string {
  const parts: string[] = []
  if (summary.requeued > 0) parts.push(`requeued ${summary.requeued}`)
  if (summary.ranked > 0) parts.push(`ranked ${summary.ranked}`)
  if (summary.unavailable > 0) parts.push(`unavailable ${summary.unavailable}`)
  if (summary.waiting > 0) parts.push(`waiting ${summary.waiting}`)
  if (summary.failed > 0) parts.push(`failed ${summary.failed}`)
  if (parts.length === 0) {
    return 'No queued jobs or expired leases'
  }
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-sources-jobs',
  start(ctx) {
    worker = createCandidateWorker(ctx, {
      scheduledRun: () =>
        ctx.workers.runScheduled(ctx, CINEMA_SOURCES_JOBS_WORKER_ID),
    })
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_SOURCES_JOBS_WORKER_ID,
      name: 'Cinema download candidates',
      description:
        'Puts back download jobs whose lease expired, and asks sources for ranked candidates for queued jobs.',
      schedule: 'Every 30 seconds',
      async run(ctx) {
        const summary = worker
          ? await worker.runOnce()
          : await chooseCandidatesForQueuedJobs(ctx)
        return formatCandidateSummary(summary)
      },
    },
  ],
}
