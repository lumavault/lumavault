import {
  AuditAction,
  type AuditEvent,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { AUDIT_ACTION_LABELS } from '#/components/admin/activity/audit-action-labels'
import { formatDateTime } from '#/lib/format'

export const auditEventsColumns: DataTableColumnDef<AuditEvent>[] = [
  {
    id: 'createdAt',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Time" />
    ),
    meta: { label: 'Time', cellClassName: 'text-muted-foreground' },
    cell: ({ row }) => formatDateTime(row.original.createdAt),
  },
  {
    id: 'action',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Action" />
    ),
    meta: { label: 'Action', cellClassName: 'font-medium' },
    cell: ({ row }) =>
      row.original.action === AuditAction.AUTH_SIGN_IN_FAILED ? (
        <Badge variant="destructive">
          {AUDIT_ACTION_LABELS[row.original.action]}
        </Badge>
      ) : (
        AUDIT_ACTION_LABELS[row.original.action]
      ),
  },
  {
    accessorKey: 'actorEmail',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Actor" />
    ),
    meta: { label: 'Actor' },
    cell: ({ row }) => row.original.actorEmail || 'Server',
  },
  {
    accessorKey: 'householdName',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Household" />
    ),
    meta: { label: 'Household', cellClassName: 'text-muted-foreground' },
    cell: ({ row }) =>
      row.original.householdName ||
      (row.original.householdId ? 'Deleted household' : '—'),
  },
]
