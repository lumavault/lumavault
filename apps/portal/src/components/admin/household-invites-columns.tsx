import type { HouseholdInvite } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatStorageCap } from '@lumavault/ui/lib/format-bytes'
import { cn } from '@lumavault/ui/lib/utils'
import { formatDate } from '#/lib/format'
import { Trash2Icon } from 'lucide-react'

import { APP_FILTER_OPTIONS, AppBadges, appLabels } from './app-badges'
import { INVITE_EXPIRING_SOON_MS } from './constants'
import { formatRelativeTime } from './format'

export interface HouseholdInvitesColumnsOptions {
  onRevoke: (invite: HouseholdInvite) => void
}

function ExpiresCell({ invite }: { invite: HouseholdInvite }) {
  if (!invite.expiresAt) return <>{formatDate(undefined)}</>
  const now = Date.now()
  const remaining = Number(invite.expiresAt.seconds) * 1000 - now
  const soon = remaining > 0 && remaining <= INVITE_EXPIRING_SOON_MS

  return (
    <div className="flex flex-col">
      <span className="lv-num">{formatDate(invite.expiresAt)}</span>
      <span
        className={cn(
          'text-xs',
          soon ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground',
        )}
      >
        {formatRelativeTime(invite.expiresAt, now)}
      </span>
    </div>
  )
}

export function createHouseholdInvitesColumns({
  onRevoke,
}: HouseholdInvitesColumnsOptions): DataTableColumnDef<HouseholdInvite>[] {
  return [
    {
      accessorKey: 'email',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Email" />
      ),
      meta: {
        label: 'Email',
        cellClassName: 'font-medium',
        filterVariant: 'text',
      },
    },
    {
      id: 'cap',
      // Unlimited sorts and filters as the largest cap.
      accessorFn: (row) => Number(row.allowance?.storageCapBytes ?? 0n),
      // Raw byte counts never appear on screen, so search skips them.
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Cap" />
      ),
      meta: {
        label: 'Cap',
        cellClassName: 'lv-num',
        filterVariant: 'number',
        filterUnit: 'bytes',
      },
      cell: ({ row }) =>
        formatStorageCap(row.original.allowance?.storageCapBytes ?? 0n),
    },
    {
      id: 'apps',
      accessorFn: (row) => appLabels(row.allowance?.enabledApps),
      enableSorting: false,
      header: 'Apps',
      meta: {
        label: 'Apps',
        filterVariant: 'select',
        filterOptions: APP_FILTER_OPTIONS,
      },
      cell: ({ row }) => (
        <AppBadges apps={row.original.allowance?.enabledApps} />
      ),
    },
    {
      id: 'seats',
      accessorFn: (row) => row.allowance?.memberLimit ?? 0,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Seats" />
      ),
      meta: {
        label: 'Seats',
        cellClassName: 'lv-num',
        filterVariant: 'number',
      },
      cell: ({ row }) => row.original.allowance?.memberLimit ?? '—',
    },
    {
      accessorKey: 'note',
      header: 'Note',
      meta: {
        label: 'Note',
        cellClassName: 'text-muted-foreground',
        filterVariant: 'text',
      },
      cell: ({ row }) => row.original.note || '—',
    },
    {
      id: 'expiresAt',
      accessorFn: (row) => Number(row.expiresAt?.seconds ?? 0n),
      // Raw epoch seconds never appear on screen, so search skips them.
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Expires" />
      ),
      meta: { label: 'Expires', filterVariant: 'date' },
      cell: ({ row }) => <ExpiresCell invite={row.original} />,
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
          variant="ghost"
          size="sm"
          onClick={() => onRevoke(row.original)}
        >
          <Trash2Icon data-icon="inline-start" />
          Revoke
        </Button>
      ),
    },
  ]
}
