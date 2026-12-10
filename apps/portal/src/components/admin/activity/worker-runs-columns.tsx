import {
  WorkerRunStatus,
  WorkerRunTrigger,
  type WorkerRunEntry,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatDateTime, formatDurationMs } from '#/lib/format'

/** Columns for the worker run list. workerNames maps worker ids to their display names. */
export function workerRunsColumns(
  workerNames: ReadonlyMap<string, string>,
): DataTableColumnDef<WorkerRunEntry>[] {
  return [
    {
      id: 'startedAt',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Started" />
      ),
      meta: { label: 'Started', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => formatDateTime(row.original.run?.startedAt),
    },
    {
      id: 'worker',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Worker" />
      ),
      meta: { label: 'Worker', cellClassName: 'font-medium' },
      cell: ({ row }) =>
        workerNames.get(row.original.workerId) ?? row.original.workerId,
    },
    {
      id: 'status',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Status" />
      ),
      meta: { label: 'Status' },
      cell: ({ row }) =>
        row.original.run?.status === WorkerRunStatus.FAILED ? (
          <Badge variant="destructive">Failed</Badge>
        ) : (
          <Badge variant="secondary">Succeeded</Badge>
        ),
    },
    {
      id: 'trigger',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Started by" />
      ),
      meta: { label: 'Started by', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) =>
        row.original.run?.trigger === WorkerRunTrigger.MANUAL
          ? row.original.actorEmail || 'Deleted user'
          : 'Schedule',
    },
    {
      id: 'duration',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Duration" />
      ),
      meta: { label: 'Duration', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => formatDurationMs(row.original.run?.durationMs ?? 0n),
    },
    {
      id: 'summary',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Result" />
      ),
      meta: { label: 'Result', cellClassName: 'whitespace-normal' },
      cell: ({ row }) => row.original.run?.summary,
    },
  ]
}
