import { mkdir } from 'node:fs/promises'
import type { ModuleContext } from '#/server/modules.js'

import {
  INGEST_FAILURE_RETRY_MS,
  INGEST_INTERVAL_MS,
  INGEST_SETTLE_MS,
} from './constants.js'
import { runIngestSweep } from './sweep.js'
import type {
  CinemaIngest,
  CinemaIngestOptions,
  IngestSweepSummary,
} from './types.js'

/** Creates a periodic ingest worker for one folder that backs off failed videos and stops cleanly. */
export function createCinemaIngest(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  ingestDir: string,
  options: CinemaIngestOptions = {},
): CinemaIngest {
  const intervalMs = options.intervalMs ?? INGEST_INTERVAL_MS
  const settleMs = options.settleMs ?? INGEST_SETTLE_MS
  const failureRetryMs = options.failureRetryMs ?? INGEST_FAILURE_RETRY_MS
  const now = options.now ?? Date.now
  const log = options.log ?? ((m: string) => console.log(`cinema ingest: ${m}`))
  const onError =
    options.onError ??
    ((err: unknown) => console.error('cinema ingest failed', err))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let abort = new AbortController()
  let inFlight: Promise<IngestSweepSummary> | null = null
  const failedUntil = new Map<string, number>()

  function skipSet(): Set<string> {
    const current = now()
    const skip = new Set<string>()
    for (const [path, until] of failedUntil) {
      if (until <= current) {
        failedUntil.delete(path)
      } else {
        skip.add(path)
      }
    }
    return skip
  }

  function runOnce(): Promise<IngestSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = mkdir(ingestDir, { recursive: true })
      .then(() =>
        runIngestSweep(ctx, ingestDir, {
          settleMs,
          now,
          skipPaths: skipSet(),
          onVideoFailed: (path, err) => {
            failedUntil.set(path, now() + failureRetryMs)
            onError(new Error(`could not ingest ${path}`, { cause: err }))
          },
          log,
          signal: abort.signal,
        }),
      )
      .catch((err): IngestSweepSummary => {
        onError(err)
        return { ingested: 0, failed: 0, removed: 0 }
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
    if (!started) {
      return
    }
    void runOnce().finally(() => {
      if (!started) {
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
      abort = new AbortController()
      scheduleLoop()
    },
    runOnce,
    async stop() {
      started = false
      clearTimeout(timer)
      timer = undefined
      abort.abort()
      if (inFlight) {
        await inFlight
      }
    },
  }
}
