import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import {
  CinemaSourcesService,
  type SourceTarget,
  type TitleDownloadStats,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useLiveStream } from '@lumavault/ui/hooks/use-live-stream'
import { useTransport } from '@lumavault/ui/rpc'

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
 * Opens one WatchRequestStats stream for all the given titles while enabled. While the stream
 * is down the caller polls.
 */
export function useRequestStats(
  targets: SourceTarget[],
  enabled: boolean,
): RequestStats {
  const transport = useTransport()
  const key = targets.map(targetKey).join(',')
  // The key stands in for the list, so a new array with the same titles keeps the stream.
  const [opened, setOpened] = React.useState({ key, targets })
  if (opened.key !== key) {
    setOpened({ key, targets })
  }
  const streamTargets = opened.targets

  const open = React.useMemo(() => {
    if (!enabled || streamTargets.length === 0) {
      return null
    }
    const client = createClient(CinemaSourcesService, transport)
    return (signal: AbortSignal) =>
      client.watchRequestStats({ targets: streamTargets }, { signal })
  }, [enabled, streamTargets, transport])
  const message = useLiveStream(open)

  const titles = React.useMemo(
    () =>
      message
        ? new Map(
            message.titles.map((title) => [targetKey(title.target), title]),
          )
        : null,
    [message],
  )

  return {
    statsOf: (target) => titles?.get(targetKey(target)),
    connected: titles !== null,
  }
}
