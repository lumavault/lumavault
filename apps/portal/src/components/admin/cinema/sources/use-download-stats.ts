import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import {
  CinemaSourcesService,
  type DownloaderStatus,
  type LiveDownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useTransport } from '@lumavault/ui/rpc'
import {
  DEFAULT_WORKER_SLOTS,
  DOWNLOAD_STATS_RETRY_MS,
  DOWNLOAD_STATS_STALL_MS,
} from '#/components/admin/cinema/sources/constants'

export interface DownloadStats {
  /** Live stats by job ID. Empty while the stream is closed. */
  jobs: ReadonlyMap<string, LiveDownloadJob>
  /** Unset while the stream is closed or the downloader has not reported for 30 seconds. */
  downloader: DownloaderStatus | undefined
  /** The slot count from the downloader's last report, kept while its status is unknown. */
  slotCount: number
}

const NO_JOBS: ReadonlyMap<string, LiveDownloadJob> = new Map()

/**
 * Opens the one WatchDownloadStats stream the Portal uses. The server closes it every 5
 * minutes, so it reopens at once; after a failure or a stall it waits a few seconds.
 */
export function useDownloadStats(): DownloadStats {
  const transport = useTransport()
  const [jobs, setJobs] = React.useState(NO_JOBS)
  const [downloader, setDownloader] = React.useState<DownloaderStatus>()
  const [slotCount, setSlotCount] = React.useState(DEFAULT_WORKER_SLOTS)

  React.useEffect(() => {
    const controller = new AbortController()
    const client = createClient(CinemaSourcesService, transport)
    let retry: ReturnType<typeof setTimeout> | undefined

    function clear() {
      setJobs(NO_JOBS)
      setDownloader(undefined)
    }

    async function open(): Promise<void> {
      let received = false
      // A half-open connection never errors, so a stream quiet past the heartbeat is dropped.
      const attempt = new AbortController()
      const abortAttempt = () => attempt.abort()
      controller.signal.addEventListener('abort', abortAttempt)
      let stall = setTimeout(abortAttempt, DOWNLOAD_STATS_STALL_MS)
      try {
        for await (const message of client.watchDownloadStats(
          {},
          { signal: attempt.signal },
        )) {
          received = true
          clearTimeout(stall)
          stall = setTimeout(abortAttempt, DOWNLOAD_STATS_STALL_MS)
          setJobs(new Map(message.jobs.map((job) => [job.jobId, job])))
          setDownloader(message.downloader)
          if (message.downloader && message.downloader.slotCount > 0) {
            setSlotCount(message.downloader.slotCount)
          }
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
      clear()
      retry = setTimeout(() => void open(), DOWNLOAD_STATS_RETRY_MS)
    }

    void open()
    return () => {
      controller.abort()
      clearTimeout(retry)
      clear()
    }
  }, [transport])

  return { jobs, downloader, slotCount }
}
