import type { User } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from '@lumavault/ui/components/ui/avatar'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatDate, initialsFor } from '#/lib/format'
import { ShieldCheckIcon, UserIcon } from 'lucide-react'

const ACCESS_OPTIONS = [
  { value: 'true', label: 'Super-Admin', icon: ShieldCheckIcon },
  { value: 'false', label: 'User', icon: UserIcon },
] as const

export const usersColumns: DataTableColumnDef<User>[] = [
  {
    accessorKey: 'name',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Name" />
    ),
    meta: {
      label: 'Name',
      cellClassName: 'font-medium',
      filterVariant: 'text',
    },
    cell: ({ row }) => (
      <div className="flex items-center gap-2">
        <Avatar size="sm">
          {row.original.imageUrl ? (
            <AvatarImage src={row.original.imageUrl} alt="" />
          ) : null}
          <AvatarFallback aria-hidden="true" className="text-[0.625rem]">
            {initialsFor(row.original.name, row.original.email)}
          </AvatarFallback>
        </Avatar>
        <span>{row.original.name}</span>
      </div>
    ),
  },
  {
    accessorKey: 'email',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Email" />
    ),
    meta: { label: 'Email', filterVariant: 'text' },
  },
  {
    accessorKey: 'isSuperAdmin',
    // The cell shows a badge, not true or false, so search skips the raw flag.
    enableGlobalFilter: false,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Access" />
    ),
    meta: {
      label: 'Access',
      filterVariant: 'select',
      filterOptions: ACCESS_OPTIONS,
    },
    cell: ({ row }) =>
      row.original.isSuperAdmin ? (
        <Badge className="pl-1.5">
          <ShieldCheckIcon />
          Super-Admin
        </Badge>
      ) : (
        <Badge variant="secondary">User</Badge>
      ),
  },
  {
    id: 'createdAt',
    accessorFn: (row) => Number(row.createdAt?.seconds ?? 0n),
    // Raw epoch seconds never appear on screen, so search skips them.
    enableGlobalFilter: false,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Joined" />
    ),
    meta: {
      label: 'Joined',
      cellClassName: 'lv-num text-muted-foreground',
      filterVariant: 'date',
    },
    cell: ({ row }) => formatDate(row.original.createdAt),
  },
]
