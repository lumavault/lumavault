import type { MemberInvite } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { roleLabel } from '@lumavault/ui/household'
import { formatDate } from '#/lib/format'
import { XIcon } from 'lucide-react'

import {
  INVITE_EXPIRING_SOON_SECONDS,
  INVITE_ROLE_FILTER_OPTIONS,
} from './constants'

export interface PendingInvitesColumnsOptions {
  isCancelling: boolean
  onCancel: (inviteId: string) => void
}

function isExpiringSoon(invite: MemberInvite, nowSeconds: number): boolean {
  const expires = Number(invite.expiresAt?.seconds ?? 0n)
  return expires > 0 && expires - nowSeconds <= INVITE_EXPIRING_SOON_SECONDS
}

export function createPendingInvitesColumns({
  isCancelling,
  onCancel,
}: PendingInvitesColumnsOptions): DataTableColumnDef<MemberInvite>[] {
  const nowSeconds = Date.now() / 1000

  return [
    {
      accessorKey: 'email',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Email" />
      ),
      meta: {
        label: 'Email',
        filterVariant: 'text',
        cellClassName: 'font-medium',
      },
    },
    {
      accessorKey: 'role',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Role" />
      ),
      meta: {
        label: 'Role',
        filterVariant: 'select',
        filterOptions: INVITE_ROLE_FILTER_OPTIONS,
      },
      cell: ({ row }) => (
        <Badge variant="secondary">{roleLabel(row.original.role)}</Badge>
      ),
    },
    {
      id: 'expiresAt',
      accessorFn: (row) => Number(row.expiresAt?.seconds ?? 0n),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Expires" />
      ),
      meta: {
        label: 'Expires',
        filterVariant: 'date',
        cellClassName: 'lv-num text-muted-foreground',
      },
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2">
          {formatDate(row.original.expiresAt)}
          {isExpiringSoon(row.original, nowSeconds) ? (
            <Badge
              variant="outline"
              className="border-amber-500/30 text-amber-700 dark:text-amber-300"
            >
              Expires soon
            </Badge>
          ) : null}
        </span>
      ),
    },
    {
      id: 'actions',
      enableHiding: false,
      enableColumnFilter: false,
      enableSorting: false,
      header: 'Action',
      meta: {
        headerClassName: 'text-right',
        cellClassName: 'text-right',
      },
      cell: ({ row }) => {
        const invite = row.original
        return (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isCancelling}
            onClick={() => onCancel(invite.id)}
            aria-label={`Cancel invite for ${invite.email}`}
          >
            <XIcon data-icon="inline-start" />
            Cancel
          </Button>
        )
      },
    },
  ]
}
