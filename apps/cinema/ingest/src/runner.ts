import { mkdir } from 'node:fs/promises'

import {
  INGEST_FAILURE_RETRY_MS,
  INGEST_INTERVAL_MS,
  INGEST_SETTLE_MS,
} from './constants.js'
import { runIngestSweep } from './sweep.js'
import type { Library } from './types.js'

export interface RunnerOptions {
  ingestDir: string
  subtitleDir: string
  signal: AbortSignal
  intervalMs?: number
  settleMs?: number
  failureRetryMs?: number
  log?: (message: string) => void
  logError?: (message: string, err: unknown) => void
}

/**
 * Checks the token, then sweeps the ingest folder on an interval until the signal aborts.
 * Each pass re-checks the token, which also keeps the session from expiring while idle.
 * A video that fails waits failureRetryMs before it is tried again.
 */
export async function runIngest(
  library: Library,
  options: RunnerOptions,
): Promise<void> {
  const intervalMs = options.intervalMs ?? INGEST_INTERVAL_MS
  const settleMs = options.settleMs ?? INGEST_SETTLE_MS
  const failureRetryMs = options.failureRetryMs ?? INGEST_FAILURE_RETRY_MS
  const log = options.log ?? ((m: string) => console.log(m))
  const logError =
    options.logError ?? ((m: string, err: unknown) => console.error(m, err))
  const { signal } = options

  const email = await library.checkSuperAdmin(signal)
  await mkdir(options.ingestDir, { recursive: true })
  await mkdir(options.subtitleDir, { recursive: true })
  log(`watching ${options.ingestDir} as ${email}`)

  const failedUntil = new Map<string, number>()
  while (!signal.aborted) {
    try {
      await library.checkSuperAdmin(signal)
      const now = Date.now()
      for (const [path, until] of failedUntil) {
        if (until <= now) failedUntil.delete(path)
      }
      const summary = await runIngestSweep(library, options.ingestDir, {
        subtitleDir: options.subtitleDir,
        settleMs,
        now: Date.now,
        skipPaths: new Set(failedUntil.keys()),
        onVideoFailed: (path, err) => {
          failedUntil.set(path, Date.now() + failureRetryMs)
          logError(`could not ingest ${path}, retrying later`, err)
        },
        log,
        signal,
      })
      if (summary.ingested + summary.failed + summary.removed > 0) {
        log(
          `pass done: ${summary.ingested} ingested, ${summary.failed} failed, ${summary.removed} removed`,
        )
      }
    } catch (err) {
      if (!signal.aborted) logError('ingest pass failed', err)
    }
    await sleep(intervalMs, signal)
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}
