import type * as React from 'react'
import type { HouseholdSummary } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import {
  computeStorageSummary,
  formatBytes,
  formatStorageCap,
  type StorageSummary,
} from '@lumavault/ui/lib/format-bytes'
import { cn } from '@lumavault/ui/lib/utils'
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  InfinityIcon,
  OctagonAlertIcon,
  SlidersHorizontalIcon,
} from 'lucide-react'

import { APP_FILTER_OPTIONS, AppBadges, appLabels } from './app-badges'
import { NEAR_CAP_PERCENT } from './constants'

export interface HouseholdsColumnsOptions {
  onEdit: (summary: HouseholdSummary) => void
}

type CapStatus = 'over' | 'near' | 'within' | 'unlimited'

const CAP_STATUS_OPTIONS = [
  { value: 'over', label: 'Over cap', icon: OctagonAlertIcon },
  { value: 'near', label: 'Near cap', icon: AlertTriangleIcon },
  { value: 'within', label: 'Within cap', icon: CheckCircle2Icon },
  { value: 'unlimited', label: 'Unlimited', icon: InfinityIcon },
] as const satisfies ReadonlyArray<{
  value: CapStatus
  label: string
  icon: React.ComponentType<{ className?: string }>
}>

/** The cap status column only feeds the full view's filter, so it starts hidden. */
export const HOUSEHOLDS_INITIAL_VISIBILITY = { capStatus: false }

function storageSummary(item: HouseholdSummary): StorageSummary | null {
  const capBytes = item.household?.allowance?.storageCapBytes ?? 0n
  return item.usage ? computeStorageSummary(item.usage, capBytes) : null
}

function capStatus(summary: StorageSummary | null): CapStatus {
  if (!summary || summary.isUnlimited) return 'unlimited'
  if (summary.isOverCap) return 'over'
  return summary.percentUsed >= NEAR_CAP_PERCENT ? 'near' : 'within'
}

function StorageCell({ item }: { item: HouseholdSummary }) {
  const capBytes = item.household?.allowance?.storageCapBytes ?? 0n
  const summary = storageSummary(item)
  if (!summary) {
    return <span className="lv-num">{formatStorageCap(capBytes)}</span>
  }
  const status = capStatus(summary)

  return (
    <div className="flex min-w-36 flex-col gap-1.5">
      <span className="lv-num">
        {formatBytes(summary.usedBytes)}
        <span className="text-muted-foreground">
          {' '}
          / {formatStorageCap(capBytes)}
        </span>
      </span>
      {summary.isUnlimited ? null : (
        <div
          aria-hidden="true"
          className="h-1 w-full max-w-40 overflow-hidden rounded-full bg-muted"
        >
          <div
            className={cn(
              'h-full rounded-full bg-primary',
              status === 'near' && 'bg-amber-500',
              status === 'over' && 'bg-destructive',
            )}
            style={{ width: `${Math.max(summary.percentUsed, 2)}%` }}
          />
        </div>
      )}
      {summary.isOverCap ? (
        <Badge variant="destructive" className="w-fit">
          Over cap
        </Badge>
      ) : summary.reservedBytes > 0n ? (
        <span className="lv-num text-xs text-muted-foreground">
          {formatBytes(summary.reservedBytes)} reserved
        </span>
      ) : null}
    </div>
  )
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
      meta: {
        label: 'Household',
        cellClassName: 'font-medium',
        filterVariant: 'text',
      },
      cell: ({ row }) => row.original.household?.name ?? '',
    },
    {
      id: 'owner',
      // Name and email together, so a filter or search on either finds the row.
      accessorFn: (row) =>
        [row.owner?.name, row.owner?.email].filter(Boolean).join(' '),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Owner" />
      ),
      meta: { label: 'Owner', filterVariant: 'text' },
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
      // Raw byte counts never appear on screen, so search skips them.
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Storage" />
      ),
      meta: {
        label: 'Storage used',
        filterVariant: 'number',
        filterUnit: 'bytes',
      },
      cell: ({ row }) => <StorageCell item={row.original} />,
    },
    {
      id: 'capStatus',
      accessorFn: (row) => capStatus(storageSummary(row)),
      // The status words are filter values, not visible text, so search skips them.
      enableGlobalFilter: false,
      header: 'Cap status',
      meta: {
        label: 'Cap status',
        filterVariant: 'select',
        filterOptions: CAP_STATUS_OPTIONS,
      },
      cell: ({ row }) =>
        CAP_STATUS_OPTIONS.find(
          (option) => option.value === capStatus(storageSummary(row.original)),
        )?.label,
    },
    {
      id: 'apps',
      accessorFn: (row) => appLabels(row.household?.allowance?.enabledApps),
      enableSorting: false,
      header: 'Apps',
      meta: {
        label: 'Apps',
        filterVariant: 'select',
        filterOptions: APP_FILTER_OPTIONS,
      },
      cell: ({ row }) => (
        <AppBadges apps={row.original.household?.allowance?.enabledApps} />
      ),
    },
    {
      accessorKey: 'memberCount',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Members" />
      ),
      meta: { label: 'Members', filterVariant: 'number' },
      cell: ({ row }) => {
        const item = row.original
        return (
          <span className="lv-num">
            {item.memberCount}
            <span className="text-muted-foreground">
              {' '}
              / {item.household?.allowance?.memberLimit ?? 0}
            </span>
            {item.pendingInviteCount > 0 ? (
              <span className="text-xs text-muted-foreground">
                {' '}
                (+{item.pendingInviteCount} pending)
              </span>
            ) : null}
          </span>
        )
      },
    },
    {
      id: 'actions',
      enableHiding: false,
      enableSorting: false,
      enableColumnFilter: false,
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
