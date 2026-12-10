import { log } from '#/lib/logger.js'
import type { ModuleContext } from '#/server/modules.js'

import {
  MATCH_BATCH_SIZE,
  MATCH_INTERVAL_MS,
  UNCERTAIN_RETRY_MS,
} from './constants.js'
import { matchUnmatchedMediaFiles } from './sweep.js'
import type {
  CinemaMatcher,
  CinemaMatcherOptions,
  MatchRunOptions,
  MatchSweepSummary,
} from './types.js'

/** Creates a periodic Cinema auto-matcher that backs off uncertain and failing files and stops cleanly on shutdown. */
export function createCinemaMatcher(
  ctx: Pick<ModuleContext, 'db' | 'config' | 'tmdb'>,
  options: CinemaMatcherOptions = {},
): CinemaMatcher {
  const intervalMs = options.intervalMs ?? MATCH_INTERVAL_MS
  const batchSize = options.batchSize ?? MATCH_BATCH_SIZE
  const uncertainRetryMs = options.uncertainRetryMs ?? UNCERTAIN_RETRY_MS
  const now = options.now ?? Date.now
  const onError =
    options.onError ??
    ((err: unknown) => log().error({ err }, 'cinema matcher sweep failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<MatchSweepSummary> | null = null
  const uncertainUntil = new Map<string, number>()

  function activeSkipSet(): Set<string> {
    const current = now()
    const skip = new Set<string>()
    for (const [id, until] of uncertainUntil) {
      if (until <= current) {
        uncertainUntil.delete(id)
      } else {
        skip.add(id)
      }
    }
    return skip
  }

  function startSweep(
    ignoreFailureBackoff = false,
  ): Promise<MatchSweepSummary> {
    const sweep = matchUnmatchedMediaFiles(ctx, {
      batchSize,
      now,
      ignoreFailureBackoff,
      shouldStop: () => stopped,
      skipFileIds: activeSkipSet(),
      onFileUncertain: (id) => {
        if (uncertainRetryMs > 0) {
          uncertainUntil.set(id, now() + uncertainRetryMs)
        }
      },
      onError,
    })
      .catch((err): MatchSweepSummary => {
        onError(err)
        return { matched: 0, skipped: 0, stoppedByCatalogError: false }
      })
      .finally(() => {
        if (inFlight === sweep) {
          inFlight = null
        }
      })
    inFlight = sweep
    return sweep
  }

  function runOnce(runOptions?: MatchRunOptions): Promise<MatchSweepSummary> {
    if (runOptions?.bypassBackoff) {
      uncertainUntil.clear()
      if (!inFlight) {
        return startSweep(true)
      }
      const prev = inFlight
      const next = prev
        .then(() => {
          if (stopped) {
            return { matched: 0, skipped: 0, stoppedByCatalogError: false }
          }
          uncertainUntil.clear()
          return startSweep(true)
        })
        .finally(() => {
          if (inFlight === next) {
            inFlight = null
          }
        })
      inFlight = next
      return next
    }
    if (inFlight) {
      return inFlight
    }
    return startSweep()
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
