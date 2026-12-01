import { Role, type Member } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { ASSIGNABLE_ROLE_ITEMS, roleLabel } from '@lumavault/ui/household'
import { formatDate } from '#/lib/format'
import { CrownIcon } from 'lucide-react'

export interface HouseholdMembersColumnsOptions {
  viewerUserId?: string
  isHouseholdAdmin: boolean
  isHouseholdOwner: boolean
  isUpdatingRole: boolean
  onRoleChange: (member: Member, nextRole: Role | null) => void
  onRequestTransfer: (member: Member) => void
}

export function createHouseholdMembersColumns({
  viewerUserId,
  isHouseholdAdmin,
  isHouseholdOwner,
  isUpdatingRole,
  onRoleChange,
  onRequestTransfer,
}: HouseholdMembersColumnsOptions): DataTableColumnDef<Member>[] {
  const columns: DataTableColumnDef<Member>[] = [
    {
      id: 'member',
      accessorFn: (row) => row.user?.name ?? '',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Member" />
      ),
      meta: { label: 'Member' },
      cell: ({ row }) => {
        const user = row.original.user
        if (!user) return null

        return (
          <div className="flex flex-col">
            <span className="font-medium">
              {user.name}
              {user.id === viewerUserId ? ' (you)' : ''}
            </span>
            <span className="text-xs text-muted-foreground">{user.email}</span>
          </div>
        )
      },
    },
    {
      accessorKey: 'role',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Role" />
      ),
      meta: { label: 'Role' },
      cell: ({ row }) => {
        const member = row.original
        const user = member.user
        const isOwner = member.role === Role.OWNER
        const canEditRole = isHouseholdAdmin && !isOwner && Boolean(user)

        if (!canEditRole || !user) {
          return (
            <Badge variant={isOwner ? 'default' : 'secondary'}>
              {roleLabel(member.role)}
            </Badge>
          )
        }

        return (
          <Select
            items={ASSIGNABLE_ROLE_ITEMS}
            value={member.role}
            onValueChange={(val) => onRoleChange(member, val)}
            disabled={isUpdatingRole}
          >
            <SelectTrigger size="sm" aria-label={`Role for ${user.name}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {ASSIGNABLE_ROLE_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )
      },
    },
    {
      id: 'joinedAt',
      accessorFn: (row) => Number(row.joinedAt?.seconds ?? 0n),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Joined" />
      ),
      meta: { label: 'Joined', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => formatDate(row.original.joinedAt),
    },
  ]

  if (isHouseholdOwner) {
    columns.push({
      id: 'ownership',
      enableHiding: false,
      header: 'Ownership',
      meta: {
        headerClassName: 'text-right',
        cellClassName: 'text-right',
      },
      cell: ({ row }) => {
        const member = row.original
        if (member.role === Role.OWNER) return null

        return (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onRequestTransfer(member)}
          >
            <CrownIcon data-icon="inline-start" />
            Make Owner
          </Button>
        )
      },
    })
  }

  return columns
}
