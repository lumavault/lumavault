import type * as React from 'react'
import {
  DownloadJobStatus,
  RequestPriority,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { Progress } from '@lumavault/ui/components/ui/progress'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
  type DataTableFacetedFilterOption,
} from '@lumavault/ui/data-table'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { isActive } from '#/components/admin/cinema/sources/download-job-history'
import { PRIORITY_LABELS } from '#/components/admin/cinema/sources/download-job-labels'
import {
  requestDetailLine,
  requestTypeLabel,
} from '#/components/admin/cinema/sources/download-job-request'
import { jobProgressPercent } from '#/components/admin/cinema/sources/running-job-progress'
import { formatDateTime } from '#/lib/format'
import { XIcon } from 'lucide-react'

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline'

const STATUSES: Record<
  DownloadJobStatus,
  { key: string; label: string; variant: BadgeVariant }
> = {
  [DownloadJobStatus.UNSPECIFIED]: {
    key: 'unknown',
    label: 'Unknown',
    variant: 'outline',
  },
  [DownloadJobStatus.QUEUED]: {
    key: 'queued',
    label: 'Queued',
    variant: 'outline',
  },
  [DownloadJobStatus.DOWNLOADING]: {
    key: 'downloading',
    label: 'Downloading',
    variant: 'secondary',
  },
  [DownloadJobStatus.READY]: {
    key: 'ready',
    label: 'Ready',
    variant: 'default',
  },
  [DownloadJobStatus.UNAVAILABLE]: {
    key: 'unavailable',
    label: 'Unavailable',
    variant: 'destructive',
  },
  [DownloadJobStatus.CANCELLED]: {
    key: 'cancelled',
    label: 'Cancelled',
    variant: 'outline',
  },
}

export const DOWNLOAD_STATUS_OPTIONS: readonly DataTableFacetedFilterOption[] =
  [
    DownloadJobStatus.QUEUED,
    DownloadJobStatus.DOWNLOADING,
    DownloadJobStatus.READY,
    DownloadJobStatus.UNAVAILABLE,
    DownloadJobStatus.CANCELLED,
  ].map((status) => ({
    label: STATUSES[status].label,
    value: STATUSES[status].key,
  }))

// Filter values are strings, so each option carries the priority enum number as text.
const PRIORITY_OPTIONS: readonly DataTableFacetedFilterOption[] = [
  RequestPriority.HIGH,
  RequestPriority.MEDIUM,
  RequestPriority.LOW,
].map((priority) => ({
  label: PRIORITY_LABELS[priority],
  value: String(priority),
}))

/** Columns the full table view can show but the card leaves hidden. */
export const DOWNLOAD_JOBS_HIDDEN_COLUMNS = { created: false, updated: false }

export function JobStatusBadge({ status }: { status: DownloadJobStatus }) {
  const { variant, label } = STATUSES[status]
  return <Badge variant={variant}>{label}</Badge>
}

function Muted({ children = '—' }: { children?: React.ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>
}

export function JobProgress({ job }: { job: DownloadJob }) {
  const { downloadedBytes, totalBytes } = job
  if (totalBytes === undefined || totalBytes === 0n) {
    return downloadedBytes > 0n ? formatBytes(downloadedBytes) : <Muted />
  }
  const percent = jobProgressPercent(job) ?? 0
  const label = `${formatBytes(downloadedBytes)} of ${formatBytes(totalBytes)}`
  return (
    <div className="flex min-w-36 flex-col gap-1">
      <Progress value={percent} aria-label={`${job.displayTitle} progress`} />
      <span className="lv-num text-xs text-muted-foreground">{label}</span>
    </div>
  )
}

function ChosenSource({ job }: { job: DownloadJob }) {
  // Attempts counts failed candidates, so it is also the index of the one being tried.
  const candidate = job.candidates[job.attempts]
  if (!candidate) return <Muted />
  return (
    <div className="flex max-w-64 flex-col">
      <span>{candidate.sourceName}</span>
      <TruncatedText className="text-xs text-muted-foreground">
        {candidate.streamTitle}
      </TruncatedText>
    </div>
  )
}

function RequestCell({ job }: { job: DownloadJob }) {
  const detail = requestDetailLine(job)
  return (
    <div className="flex max-w-64 flex-col">
      <span>{requestTypeLabel(job)}</span>
      {detail ? (
        <TruncatedText className="text-xs text-muted-foreground">
          {detail}
        </TruncatedText>
      ) : null}
    </div>
  )
}

export function createDownloadJobsColumns(actions: {
  onOpen: (job: DownloadJob) => void
  onCancel: (job: DownloadJob) => void
}): DataTableColumnDef<DownloadJob>[] {
  return [
    {
      accessorKey: 'displayTitle',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Title" />
      ),
      meta: {
        label: 'Title',
        cellClassName: 'font-medium',
        filterVariant: 'text',
      },
      cell: ({ row }) => (
        <Button
          type="button"
          variant="link"
          className="h-auto px-0 font-medium"
          onClick={() => actions.onOpen(row.original)}
        >
          {row.original.displayTitle}
        </Button>
      ),
    },
    {
      id: 'request',
      accessorFn: (row) => requestTypeLabel(row),
      enableSorting: false,
      header: () => 'Request',
      meta: { label: 'Request', filterVariant: 'select' },
      cell: ({ row }) => <RequestCell job={row.original} />,
    },
    {
      id: 'priority',
      accessorFn: (row) => row.priority,
      // Enum numbers, percents and epoch seconds never appear on screen, so search skips them.
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Priority" />
      ),
      meta: {
        label: 'Priority',
        filterVariant: 'select',
        filterOptions: PRIORITY_OPTIONS,
      },
      cell: ({ row }) => PRIORITY_LABELS[row.original.priority],
    },
    {
      id: 'status',
      accessorFn: (row) => STATUSES[row.status].key,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Status" />
      ),
      meta: {
        label: 'Status',
        filterVariant: 'select',
        filterOptions: DOWNLOAD_STATUS_OPTIONS,
      },
      cell: ({ row }) => <JobStatusBadge status={row.original.status} />,
    },
    {
      id: 'progress',
      accessorFn: (row) => jobProgressPercent(row) ?? undefined,
      enableGlobalFilter: false,
      enableSorting: false,
      header: () => 'Progress',
      meta: { label: 'Progress (%)', filterVariant: 'number' },
      cell: ({ row }) => <JobProgress job={row.original} />,
    },
    {
      id: 'source',
      accessorFn: (row) => row.candidates[row.attempts]?.sourceName ?? '',
      enableSorting: false,
      header: () => 'Source',
      meta: { label: 'Source', filterVariant: 'select' },
      cell: ({ row }) => <ChosenSource job={row.original} />,
    },
    {
      accessorKey: 'attempts',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Failed attempts" />
      ),
      meta: {
        label: 'Failed attempts',
        cellClassName: 'lv-num',
        filterVariant: 'number',
      },
    },
    {
      accessorKey: 'error',
      enableSorting: false,
      header: () => 'Error',
      meta: {
        label: 'Error',
        cellClassName: 'max-w-64 whitespace-normal text-destructive',
        filterVariant: 'text',
      },
      cell: ({ row }) => row.original.error || <Muted />,
    },
    {
      id: 'created',
      accessorFn: (row) => Number(row.createdAt?.seconds ?? 0n),
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Requested" />
      ),
      meta: {
        label: 'Requested',
        cellClassName: 'lv-num text-muted-foreground',
        filterVariant: 'date',
      },
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      id: 'updated',
      accessorFn: (row) => Number(row.updatedAt?.seconds ?? 0n),
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Updated" />
      ),
      meta: {
        label: 'Updated',
        cellClassName: 'lv-num text-muted-foreground',
        filterVariant: 'date',
      },
      cell: ({ row }) => formatDateTime(row.original.updatedAt),
    },
    {
      id: 'actions',
      enableHiding: false,
      enableColumnFilter: false,
      header: () => <span className="sr-only">Actions</span>,
      meta: { headerClassName: 'w-12', cellClassName: 'text-right' },
      cell: ({ row }) =>
        isActive(row.original) ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Cancel ${row.original.displayTitle}`}
            onClick={() => actions.onCancel(row.original)}
          >
            <XIcon />
          </Button>
        ) : null,
    },
  ]
}
