import { mkdir } from 'node:fs/promises'

import {
  INGEST_FAILURE_RETRY_MS,
  INGEST_INTERVAL_MS,
  INGEST_SETTLE_MS,
} from './constants.js'
import { runIngestSweep } from './sweep.js'
import type { IngestEvent, Library } from './types.js'

export interface RunnerOptions {
  ingestDir: string
  subtitleDir: string
  signal: AbortSignal
  onEvent: (event: IngestEvent) => void
  intervalMs?: number
  settleMs?: number
  failureRetryMs?: number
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
  const { signal, onEvent } = options

  const email = await library.checkSuperAdmin(signal)
  await mkdir(options.ingestDir, { recursive: true })
  await mkdir(options.subtitleDir, { recursive: true })
  onEvent({ type: 'ready', email, ingestDir: options.ingestDir })

  const retryAt = new Map<string, number>()
  const archiveRetryAt = new Map<string, number>()
  while (!signal.aborted) {
    try {
      await library.checkSuperAdmin(signal)
      const now = Date.now()
      for (const [path, at] of retryAt) {
        if (at <= now) retryAt.delete(path)
      }
      for (const [mediaFileId, at] of archiveRetryAt) {
        if (at <= now) archiveRetryAt.delete(mediaFileId)
      }
      await runIngestSweep(library, options.ingestDir, {
        subtitleDir: options.subtitleDir,
        settleMs,
        now: Date.now,
        retryAt,
        archiveRetryAt,
        onVideoFailed: (path) => {
          const at = Date.now() + failureRetryMs
          retryAt.set(path, at)
          return at
        },
        onArchiveFailed: (mediaFileId) => {
          const at = Date.now() + failureRetryMs
          archiveRetryAt.set(mediaFileId, at)
          return at
        },
        onEvent,
        signal,
      })
    } catch (err) {
      if (!signal.aborted) {
        onEvent({
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
    if (!signal.aborted) {
      onEvent({ type: 'idle', nextScanAt: Date.now() + intervalMs })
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
