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

export interface PendingInvitesColumnsOptions {
  isCancelling: boolean
  onCancel: (inviteId: string) => void
}

export function createPendingInvitesColumns({
  isCancelling,
  onCancel,
}: PendingInvitesColumnsOptions): DataTableColumnDef<MemberInvite>[] {
  return [
    {
      accessorKey: 'email',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Email" />
      ),
      meta: { label: 'Email', cellClassName: 'font-medium' },
    },
    {
      accessorKey: 'role',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Role" />
      ),
      meta: { label: 'Role' },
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
