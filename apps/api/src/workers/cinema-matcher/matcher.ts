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
  MatchSweepSummary,
} from './types.js'

/** Creates a periodic Cinema auto-matcher that backs off uncertain files and stops cleanly on shutdown. */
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
    ((err: unknown) => console.error('cinema matcher sweep failed', err))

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

  function runOnce(): Promise<MatchSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = matchUnmatchedMediaFiles(ctx, {
      batchSize,
      now,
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

  function scheduleLoop(): void {
    if (stopped) {
      return
    }
    void runOnce().finally(() => {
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
