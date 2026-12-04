import type * as React from 'react'
import {
  DownloadJobStatus,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { Progress } from '@lumavault/ui/components/ui/progress'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
  type DataTableFacetedFilterOption,
} from '@lumavault/ui/data-table'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { isActive } from '#/components/admin/cinema/sources/download-job-history'
import { PRIORITY_LABELS } from '#/components/admin/cinema/sources/download-job-labels'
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
  const capped = downloadedBytes > totalBytes ? totalBytes : downloadedBytes
  // Bigint math keeps precision on files above 2^53 bytes; one decimal of percent is enough.
  const percent = Number((capped * 1000n) / totalBytes) / 10
  const label = `${formatBytes(downloadedBytes)} of ${formatBytes(totalBytes)}`
  return (
    <div className="flex min-w-36 flex-col gap-1">
      <Progress value={percent} aria-label={`${job.displayTitle} progress`} />
      <span className="text-xs text-muted-foreground tabular-nums">
        {label}
      </span>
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
      <span className="truncate text-xs text-muted-foreground">
        {candidate.streamTitle}
      </span>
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
      meta: { label: 'Title', cellClassName: 'font-medium' },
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
      id: 'priority',
      accessorFn: (row) => row.priority,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Priority" />
      ),
      meta: { label: 'Priority' },
      cell: ({ row }) => PRIORITY_LABELS[row.original.priority],
    },
    {
      id: 'status',
      accessorFn: (row) => STATUSES[row.status].key,
      // The faceted filter stores the picked statuses as an array; the row value is one status.
      filterFn: (row, columnId, picked: string[]) =>
        picked.includes(row.getValue<string>(columnId)),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Status" />
      ),
      meta: { label: 'Status' },
      cell: ({ row }) => <JobStatusBadge status={row.original.status} />,
    },
    {
      id: 'progress',
      enableSorting: false,
      header: () => 'Progress',
      meta: { label: 'Progress' },
      cell: ({ row }) => <JobProgress job={row.original} />,
    },
    {
      id: 'source',
      enableSorting: false,
      header: () => 'Source',
      meta: { label: 'Source' },
      cell: ({ row }) => <ChosenSource job={row.original} />,
    },
    {
      accessorKey: 'attempts',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Failed attempts" />
      ),
      meta: { label: 'Failed attempts', cellClassName: 'tabular-nums' },
    },
    {
      accessorKey: 'error',
      enableSorting: false,
      header: () => 'Error',
      meta: {
        label: 'Error',
        cellClassName: 'max-w-64 whitespace-normal text-destructive',
      },
      cell: ({ row }) => row.original.error || <Muted />,
    },
    {
      id: 'actions',
      enableHiding: false,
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
