import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import {
  CinemaSourcesService,
  type SourceTarget,
  type TitleDownloadStats,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useTransport } from '@lumavault/ui/rpc'
import {
  REQUEST_STATS_RETRY_MS,
  REQUEST_STATS_STALL_MS,
} from '#/components/sources/constants'

export function targetKey(target: SourceTarget | undefined): string {
  switch (target?.target.case) {
    case 'tmdbMovieId':
      return `movie:${target.target.value}`
    case 'episode': {
      const { tmdbSeriesId, seasonNumber, episodeNumber } = target.target.value
      return `episode:${tmdbSeriesId}:${seasonNumber}:${episodeNumber}`
    }
    default:
      return ''
  }
}

export interface RequestStats {
  // Undefined while the stream is closed or has not sent its first message.
  statsOf: (target: SourceTarget) => TitleDownloadStats | undefined
  // True once the stream has sent its first message, until it fails or closes.
  connected: boolean
}

/**
 * Opens one WatchRequestStats stream for all the given titles while enabled. The server closes
 * it every 5 minutes, so it reopens at once; after a failure or a stall it waits a few seconds,
 * and the caller polls meanwhile.
 */
export function useRequestStats(
  targets: SourceTarget[],
  enabled: boolean,
): RequestStats {
  const transport = useTransport()
  const [titles, setTitles] = React.useState<Map<
    string,
    TitleDownloadStats
  > | null>(null)
  const key = targets.map(targetKey).join(',')
  // The key stands in for the list, so a new array with the same titles keeps the stream.
  const [opened, setOpened] = React.useState({ key, targets })
  if (opened.key !== key) {
    setOpened({ key, targets })
  }
  const streamTargets = opened.targets

  React.useEffect(() => {
    if (!enabled || streamTargets.length === 0) {
      return
    }
    const controller = new AbortController()
    const client = createClient(CinemaSourcesService, transport)
    let retry: ReturnType<typeof setTimeout> | undefined

    async function open(): Promise<void> {
      let received = false
      // A half-open connection never errors, so a stream quiet past the heartbeat is dropped.
      const attempt = new AbortController()
      const abortAttempt = () => attempt.abort()
      controller.signal.addEventListener('abort', abortAttempt)
      let stall = setTimeout(abortAttempt, REQUEST_STATS_STALL_MS)
      try {
        for await (const message of client.watchRequestStats(
          { targets: streamTargets },
          { signal: attempt.signal },
        )) {
          received = true
          clearTimeout(stall)
          stall = setTimeout(abortAttempt, REQUEST_STATS_STALL_MS)
          setTitles(
            new Map(
              message.titles.map((title) => [targetKey(title.target), title]),
            ),
          )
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
      if (received) {
        // A clean close after messages is the server's 5 minute limit.
        void open()
        return
      }
      setTitles(null)
      retry = setTimeout(() => void open(), REQUEST_STATS_RETRY_MS)
    }

    void open()
    return () => {
      controller.abort()
      clearTimeout(retry)
      setTitles(null)
    }
  }, [enabled, streamTargets, transport])

  return {
    statsOf: (target) => titles?.get(targetKey(target)),
    connected: titles !== null,
  }
}
