import type { HouseholdSummary } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { appLabel } from '@lumavault/ui/household'
import {
  computeStorageSummary,
  formatBytes,
  formatStorageCap,
} from '@lumavault/ui/lib/format-bytes'
import { SlidersHorizontalIcon } from 'lucide-react'

export interface HouseholdsColumnsOptions {
  onEdit: (summary: HouseholdSummary) => void
}

export function createHouseholdsColumns({
  onEdit,
}: HouseholdsColumnsOptions): DataTableColumnDef<HouseholdSummary>[] {
  return [
    {
      id: 'name',
      accessorFn: (row) => row.household?.name ?? '',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Household" />
      ),
      meta: { label: 'Household', cellClassName: 'font-medium' },
      cell: ({ row }) => row.original.household?.name ?? '',
    },
    {
      id: 'owner',
      accessorFn: (row) => row.owner?.name ?? '',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Owner" />
      ),
      meta: { label: 'Owner' },
      cell: ({ row }) => (
        <div className="flex flex-col">
          <span>{row.original.owner?.name ?? '—'}</span>
          <span className="text-xs text-muted-foreground">
            {row.original.owner?.email ?? ''}
          </span>
        </div>
      ),
    },
    {
      id: 'storage',
      accessorFn: (row) => Number(row.usage?.usedBytes ?? 0n),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Storage" />
      ),
      meta: { label: 'Storage' },
      cell: ({ row }) => {
        const item = row.original
        const capBytes = item.household?.allowance?.storageCapBytes ?? 0n
        const summary = item.usage
          ? computeStorageSummary(item.usage, capBytes)
          : null

        return (
          <div className="flex flex-col gap-1">
            <span>
              {summary
                ? `${formatBytes(summary.usedBytes)} / ${formatStorageCap(capBytes)}`
                : formatStorageCap(capBytes)}
            </span>
            {summary?.isOverCap ? (
              <Badge variant="destructive" className="w-fit">
                Over cap
              </Badge>
            ) : summary && summary.reservedBytes > 0n ? (
              <span className="text-xs text-muted-foreground">
                {formatBytes(summary.reservedBytes)} reserved
              </span>
            ) : null}
          </div>
        )
      },
    },
    {
      id: 'apps',
      header: 'Apps',
      meta: { label: 'Apps' },
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {(row.original.household?.allowance?.enabledApps ?? []).map((app) => (
            <Badge key={app} variant="secondary">
              {appLabel(app)}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      accessorKey: 'memberCount',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Members" />
      ),
      meta: { label: 'Members' },
      cell: ({ row }) => {
        const item = row.original
        return (
          <>
            {item.memberCount} / {item.household?.allowance?.memberLimit ?? 0}
            {item.pendingInviteCount > 0 ? (
              <span className="text-xs text-muted-foreground">
                {' '}
                (+{item.pendingInviteCount} pending)
              </span>
            ) : null}
          </>
        )
      },
    },
    {
      id: 'actions',
      enableHiding: false,
      header: 'Action',
      meta: {
        headerClassName: 'text-right',
        cellClassName: 'text-right',
      },
      cell: ({ row }) => (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onEdit(row.original)}
        >
          <SlidersHorizontalIcon data-icon="inline-start" />
          Edit allowance
        </Button>
      ),
    },
  ]
}
