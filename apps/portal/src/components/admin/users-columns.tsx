import type { User } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatDate } from '#/lib/format'

export const usersColumns: DataTableColumnDef<User>[] = [
  {
    accessorKey: 'name',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Name" />
    ),
    meta: { label: 'Name', cellClassName: 'font-medium' },
  },
  {
    accessorKey: 'email',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Email" />
    ),
    meta: { label: 'Email' },
  },
  {
    accessorKey: 'isSuperAdmin',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Access" />
    ),
    meta: { label: 'Access' },
    cell: ({ row }) =>
      row.original.isSuperAdmin ? (
        <Badge>Super-Admin</Badge>
      ) : (
        <Badge variant="secondary">User</Badge>
      ),
  },
  {
    id: 'createdAt',
    accessorFn: (row) => Number(row.createdAt?.seconds ?? 0n),
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Joined" />
    ),
    meta: { label: 'Joined', cellClassName: 'text-muted-foreground' },
    cell: ({ row }) => formatDate(row.original.createdAt),
  },
]
