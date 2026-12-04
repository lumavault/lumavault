import * as React from 'react'
import {
  CinemaSourcesService,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { DataTable } from '@lumavault/ui/data-table'
import { createConnectQueryKey, useQueryClient } from '@lumavault/ui/rpc'
import { CancelDownloadDialog } from '#/components/admin/cinema/sources/cancel-download-dialog'
import { DownloadJobSheet } from '#/components/admin/cinema/sources/download-job-sheet'
import {
  createDownloadJobsColumns,
  DOWNLOAD_STATUS_OPTIONS,
} from '#/components/admin/cinema/sources/download-jobs-columns'
import { DownloadIcon } from 'lucide-react'

interface DownloadsCardProps {
  jobs: DownloadJob[]
  isPending: boolean
  errorMessage: string | undefined
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
}

export function DownloadsCard({
  jobs,
  isPending,
  errorMessage,
  hasPrevious,
  nextPageToken,
  onPrevious,
  onNext,
}: DownloadsCardProps) {
  const queryClient = useQueryClient()
  const [cancelJob, setCancelJob] = React.useState<DownloadJob | null>(null)
  const [openJob, setOpenJob] = React.useState<DownloadJob | null>(null)
  const columns = React.useMemo(
    () =>
      createDownloadJobsColumns({ onOpen: setOpenJob, onCancel: setCancelJob }),
    [],
  )
  // Follows the list's refreshes so the open job's step and progress stay current.
  const shownJob = openJob
    ? (jobs.find((job) => job.id === openJob.id) ?? openJob)
    : null

  function refreshJobs() {
    void queryClient.invalidateQueries({
      queryKey: createConnectQueryKey({
        schema: CinemaSourcesService.method.listDownloadJobs,
        cardinality: 'finite',
      }),
    })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Downloads</CardTitle>
        <CardDescription>
          Titles viewers requested, newest first. Each tries up to three
          candidates before it shows as unavailable.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : errorMessage ? (
          <StatusAlert variant="destructive" description={errorMessage} />
        ) : (
          <DataTable
            columns={columns}
            data={jobs}
            getRowId={(row) => row.id}
            facetedFilterInformation={{
              columnId: 'status',
              title: 'Status',
              options: DOWNLOAD_STATUS_OPTIONS,
            }}
            emptyState={
              <EmptyState icon={<DownloadIcon />} title="No downloads yet." />
            }
            emptyMessage="No downloads with this status on this page."
            cursorPagination={{
              hasPrevious,
              nextPageToken,
              onPrevious,
              onNext,
            }}
          />
        )}
      </CardContent>
      <DownloadJobSheet job={shownJob} onClose={() => setOpenJob(null)} />
      <CancelDownloadDialog
        job={cancelJob}
        onCancelled={refreshJobs}
        onClose={() => setCancelJob(null)}
      />
    </Card>
  )
}
