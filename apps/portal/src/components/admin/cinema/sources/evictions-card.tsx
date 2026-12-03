import type { Eviction } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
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
import {
  DataTable,
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { formatDateTime } from '#/lib/format'
import { ArchiveIcon } from 'lucide-react'

const COLUMNS: DataTableColumnDef<Eviction>[] = [
  {
    accessorKey: 'displayTitle',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Title" />
    ),
    meta: { label: 'Title', cellClassName: 'font-medium' },
  },
  {
    id: 'size',
    accessorFn: (row) => row.sizeBytes,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Size" />
    ),
    meta: { label: 'Size', cellClassName: 'tabular-nums' },
    cell: ({ row }) => formatBytes(row.original.sizeBytes),
  },
  {
    id: 'lastActivity',
    accessorFn: (row) => row.lastActivityAt?.seconds,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Last activity" />
    ),
    meta: { label: 'Last activity' },
    cell: ({ row }) => formatDateTime(row.original.lastActivityAt),
  },
  {
    id: 'evicted',
    accessorFn: (row) => row.evictedAt?.seconds,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Evicted" />
    ),
    meta: { label: 'Evicted' },
    cell: ({ row }) => formatDateTime(row.original.evictedAt),
  },
]

interface EvictionsCardProps {
  evictions: Eviction[]
  isPending: boolean
  errorMessage: string | undefined
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
}

export function EvictionsCard({
  evictions,
  isPending,
  errorMessage,
  hasPrevious,
  nextPageToken,
  onPrevious,
  onNext,
}: EvictionsCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Evictions</CardTitle>
        <CardDescription>
          Files removed to keep the library under its cap, newest first. Each
          title stays in the catalog with its watch progress and can be
          requested again.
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
            columns={COLUMNS}
            data={evictions}
            getRowId={(row) => row.id}
            emptyState={
              <EmptyState icon={<ArchiveIcon />} title="Nothing evicted yet." />
            }
            cursorPagination={{
              hasPrevious,
              nextPageToken,
              onPrevious,
              onNext,
            }}
          />
        )}
      </CardContent>
    </Card>
  )
}
