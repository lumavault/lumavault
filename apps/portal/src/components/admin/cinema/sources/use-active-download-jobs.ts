import * as React from 'react'
import {
  CinemaSourcesService,
  DownloadJobStatus,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useQuery } from '@lumavault/ui/rpc'
import {
  ACTIVE_JOBS_PAGE_SIZE,
  DOWNLOADS_REFRESH_MS,
} from '#/components/admin/cinema/sources/constants'

export interface ActiveDownloadJobs {
  /** Running jobs, then queued jobs in claim order. Unset until both lists load. */
  jobs: DownloadJob[] | undefined
  /** True when more jobs are active than one page holds. */
  partial: boolean
  isPending: boolean
  error: Error | null
}

/**
 * Loads running and queued jobs apart from the history page. Running jobs get their own list
 * so a burst of newer queued jobs can never push them out of the worker slots, and queued jobs
 * come from the front of the line in the order the server claims them.
 */
export function useActiveDownloadJobs(): ActiveDownloadJobs {
  const downloading = useQuery(
    CinemaSourcesService.method.listDownloadJobs,
    {
      statuses: [DownloadJobStatus.DOWNLOADING],
      pageSize: ACTIVE_JOBS_PAGE_SIZE,
    },
    { refetchInterval: DOWNLOADS_REFRESH_MS },
  )
  const queued = useQuery(
    CinemaSourcesService.method.listQueuedDownloadJobs,
    { pageSize: ACTIVE_JOBS_PAGE_SIZE },
    { refetchInterval: DOWNLOADS_REFRESH_MS },
  )

  const jobs = React.useMemo(
    () =>
      downloading.data && queued.data
        ? [...downloading.data.jobs, ...queued.data.jobs]
        : undefined,
    [downloading.data, queued.data],
  )

  return {
    jobs,
    partial:
      (downloading.data?.nextPageToken ?? '') !== '' ||
      (queued.data?.more ?? false),
    isPending: downloading.isPending || queued.isPending,
    error: downloading.error ?? queued.error,
  }
}
