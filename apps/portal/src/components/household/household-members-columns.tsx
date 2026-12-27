import { Role, type Member } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from '@lumavault/ui/components/ui/avatar'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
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
import { formatDate, initialsFor } from '#/lib/format'
import { CrownIcon } from 'lucide-react'

import { MEMBER_ROLE_FILTER_OPTIONS } from './constants'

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
      meta: { label: 'Member', filterVariant: 'text' },
      cell: ({ row }) => {
        const user = row.original.user
        if (!user) return null

        return (
          <div className="flex items-center gap-2.5">
            <Avatar size="sm">
              {user.imageUrl ? (
                <AvatarImage src={user.imageUrl} alt="" />
              ) : null}
              <AvatarFallback className="font-medium">
                {initialsFor(user.name, user.email)}
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-col">
              <span className="flex items-center gap-1.5">
                <TruncatedText className="font-medium">
                  {user.name}
                </TruncatedText>
                {user.id === viewerUserId ? (
                  <Badge variant="outline" className="h-4 px-1.5">
                    You
                  </Badge>
                ) : null}
              </span>
              <TruncatedText className="text-xs text-muted-foreground">
                {user.email}
              </TruncatedText>
            </div>
          </div>
        )
      },
    },
    {
      // Hidden inline, where the member cell already shows it; makes email searchable when maximized.
      id: 'email',
      accessorFn: (row) => row.user?.email ?? '',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Email" />
      ),
      meta: { label: 'Email', filterVariant: 'text' },
    },
    {
      accessorKey: 'role',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Role" />
      ),
      meta: {
        label: 'Role',
        filterVariant: 'select',
        filterOptions: MEMBER_ROLE_FILTER_OPTIONS,
      },
      cell: ({ row }) => {
        const member = row.original
        const user = member.user
        const isOwner = member.role === Role.OWNER
        const canEditRole = isHouseholdAdmin && !isOwner && Boolean(user)

        if (!canEditRole || !user) {
          return (
            <Badge variant={isOwner ? 'default' : 'secondary'}>
              {isOwner ? <CrownIcon data-icon="inline-start" /> : null}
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
      meta: {
        label: 'Joined',
        filterVariant: 'date',
        cellClassName: 'lv-num text-muted-foreground',
      },
      cell: ({ row }) => formatDate(row.original.joinedAt),
    },
  ]

  if (isHouseholdOwner) {
    columns.push({
      id: 'ownership',
      enableHiding: false,
      enableColumnFilter: false,
      enableSorting: false,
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
