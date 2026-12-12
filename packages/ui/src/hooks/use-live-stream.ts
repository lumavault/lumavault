import * as React from 'react'

// How long to wait before reopening a live stream after it fails.
export const LIVE_STREAM_RETRY_MS = 5_000

// How long a live stream may go quiet before it counts as dropped. The API sends a heartbeat
// every 15 seconds, so this allows one to go missing.
export const LIVE_STREAM_STALL_MS = 30_000

/**
 * Keeps a server stream open while open is set and returns its latest message, or undefined
 * while it is closed or has not sent one. The API closes live streams every 5 minutes, so a
 * clean close after messages reopens at once; after a failure or a stall it waits a few
 * seconds. Pass a stable open function, since a new one reopens the stream.
 */
export function useLiveStream<T>(
  open: ((signal: AbortSignal) => AsyncIterable<T>) | null,
): T | undefined {
  const [message, setMessage] = React.useState<T>()

  React.useEffect(() => {
    if (!open) {
      return
    }
    const openStream = open
    const controller = new AbortController()
    let retry: ReturnType<typeof setTimeout> | undefined

    async function run(): Promise<void> {
      let received = false
      // A half-open connection never errors, so a stream quiet past the heartbeat is dropped.
      const attempt = new AbortController()
      const abortAttempt = () => attempt.abort()
      controller.signal.addEventListener('abort', abortAttempt)
      let stall = setTimeout(abortAttempt, LIVE_STREAM_STALL_MS)
      try {
        for await (const next of openStream(attempt.signal)) {
          received = true
          clearTimeout(stall)
          stall = setTimeout(abortAttempt, LIVE_STREAM_STALL_MS)
          setMessage(next)
        }
      } catch {
        received = false
      } finally {
        clearTimeout(stall)
        controller.signal.removeEventListener('abort', abortAttempt)
      }
      if (controller.signal.aborted) {
        return
      }
      // A stalled stream may end without an error, so only a close the server chose reopens at once.
      if (received && !attempt.signal.aborted) {
        void run()
        return
      }
      setMessage(undefined)
      retry = setTimeout(() => void run(), LIVE_STREAM_RETRY_MS)
    }

    void run()
    return () => {
      controller.abort()
      clearTimeout(retry)
      setMessage(undefined)
    }
  }, [open])

  return message
}
