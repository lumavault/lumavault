import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import {
  CinemaSourcesService,
  type DownloaderStatus,
  type LiveDownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useLiveStream } from '@lumavault/ui/hooks/use-live-stream'
import { useTransport } from '@lumavault/ui/rpc'
import { DEFAULT_WORKER_SLOTS } from '#/components/admin/cinema/sources/constants'

export interface DownloadStats {
  /** Live stats by job ID. Empty while the stream is closed. */
  jobs: ReadonlyMap<string, LiveDownloadJob>
  /** Unset while the stream is closed or the downloader has not reported for 30 seconds. */
  downloader: DownloaderStatus | undefined
  /** The slot count from the downloader's last report, kept while its status is unknown. */
  slotCount: number
}

const NO_JOBS: ReadonlyMap<string, LiveDownloadJob> = new Map()

/** Opens the one WatchDownloadStats stream the Portal uses. */
export function useDownloadStats(): DownloadStats {
  const transport = useTransport()
  const open = React.useMemo(() => {
    const client = createClient(CinemaSourcesService, transport)
    return (signal: AbortSignal) => client.watchDownloadStats({}, { signal })
  }, [transport])
  const message = useLiveStream(open)

  const jobs = React.useMemo(
    () =>
      message ? new Map(message.jobs.map((job) => [job.jobId, job])) : NO_JOBS,
    [message],
  )
  const downloader = message?.downloader

  const [slotCount, setSlotCount] = React.useState(DEFAULT_WORKER_SLOTS)
  const reported = downloader?.slotCount ?? 0
  if (reported > 0 && reported !== slotCount) {
    setSlotCount(reported)
  }

  return { jobs, downloader, slotCount }
}
