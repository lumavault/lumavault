import type { HouseholdInvite } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { appLabel } from '@lumavault/ui/household'
import { formatStorageCap } from '@lumavault/ui/lib/format-bytes'
import { formatDate } from '#/lib/format'
import { Trash2Icon } from 'lucide-react'

export interface HouseholdInvitesColumnsOptions {
  onRevoke: (invite: HouseholdInvite) => void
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
      meta: { label: 'Email', cellClassName: 'font-medium' },
    },
    {
      id: 'cap',
      accessorFn: (row) => Number(row.allowance?.storageCapBytes ?? 0n),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Cap" />
      ),
      meta: { label: 'Cap' },
      cell: ({ row }) =>
        formatStorageCap(row.original.allowance?.storageCapBytes ?? 0n),
    },
    {
      id: 'apps',
      header: 'Apps',
      meta: { label: 'Apps' },
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {(row.original.allowance?.enabledApps ?? []).map((app) => (
            <Badge key={app} variant="secondary">
              {appLabel(app)}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      id: 'seats',
      accessorFn: (row) => row.allowance?.memberLimit ?? 0,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Seats" />
      ),
      meta: { label: 'Seats' },
      cell: ({ row }) => row.original.allowance?.memberLimit ?? '—',
    },
    {
      accessorKey: 'note',
      header: 'Note',
      meta: { label: 'Note', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => row.original.note || '—',
    },
    {
      id: 'expiresAt',
      accessorFn: (row) => Number(row.expiresAt?.seconds ?? 0n),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Expires" />
      ),
      meta: { label: 'Expires', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => formatDate(row.original.expiresAt),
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
