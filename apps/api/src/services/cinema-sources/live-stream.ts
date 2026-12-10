import { setTimeout as sleep } from 'node:timers/promises'

import {
  LIVE_STREAM_HEARTBEAT_MS,
  LIVE_STREAM_MAX_OPEN_MS,
  LIVE_STREAM_PUSH_MS,
} from './constants.js'

/** How often a live stream pushes, resends unchanged state, and how long it stays open. */
export interface LiveStreamTiming {
  pushMs: number
  heartbeatMs: number
  maxOpenMs: number
}

export const LIVE_STREAM_TIMING: LiveStreamTiming = {
  pushMs: LIVE_STREAM_PUSH_MS,
  heartbeatMs: LIVE_STREAM_HEARTBEAT_MS,
  maxOpenMs: LIVE_STREAM_MAX_OPEN_MS,
}

// Every open stream, so shutdown can end them instead of waiting up to their full lifetime.
const open = new Set<AbortController>()
let stopped = false

/**
 * Yields build() at once, then again whenever version() changes, checked every pushMs, or after
 * heartbeatMs with no change. Ends after maxOpenMs, when signal aborts, or on stopLiveStreams.
 */
export async function* watchLive<T>(
  signal: AbortSignal,
  version: () => number,
  build: () => T | Promise<T>,
  timing: LiveStreamTiming = LIVE_STREAM_TIMING,
): AsyncGenerator<T> {
  if (stopped) {
    return
  }
  const stop = new AbortController()
  open.add(stop)
  const ended = AbortSignal.any([signal, stop.signal])
  try {
    const closeAt = Date.now() + timing.maxOpenMs
    let sentVersion = version()
    let sentAt = Date.now()
    yield await build()
    for (;;) {
      const wait = Math.min(timing.pushMs, closeAt - Date.now())
      if (wait <= 0 || ended.aborted) {
        return
      }
      try {
        await sleep(wait, undefined, { signal: ended })
      } catch {
        return
      }
      const current = version()
      if (
        current !== sentVersion ||
        Date.now() - sentAt >= timing.heartbeatMs
      ) {
        sentVersion = current
        sentAt = Date.now()
        yield await build()
      }
    }
  } finally {
    open.delete(stop)
  }
}

/** Lets live streams open again after a stop. */
export function startLiveStreams(): void {
  stopped = false
}

/** Ends every open live stream at once and refuses new ones, for shutdown. */
export function stopLiveStreams(): void {
  stopped = true
  for (const stop of open) {
    stop.abort()
  }
}
