import * as React from 'react'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { useCursorPagination } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { DataTable } from '@lumavault/ui/data-table'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { RefreshButton } from '#/components/admin/refresh-button'
import { TableSkeleton } from '#/components/admin/table-skeleton'
import { usersColumns } from '#/components/admin/users-columns'
import { rpcErrorMessage } from '#/lib/format'
import { UsersIcon } from 'lucide-react'

const PAGE_SIZE = 20

function AdminUsersPage() {
  const [submittedQuery, setSubmittedQuery] = React.useState('')
  const pagination = useCursorPagination()

  const usersQuery = useQuery(
    IamService.method.listUsers,
    {
      query: submittedQuery,
      pageSize: PAGE_SIZE,
      pageToken: pagination.pageToken,
    },
    // Keeps the last results on screen while the next search loads, so typing does not flash a skeleton.
    { placeholderData: (previous) => previous },
  )

  const users = React.useMemo(
    () => usersQuery.data?.users ?? [],
    [usersQuery.data?.users],
  )
  const nextPageToken = usersQuery.data?.nextPageToken ?? ''

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={UsersIcon}
        title="Users"
        description="Browse and search all accounts on this LumaVault server."
        actions={
          <RefreshButton
            id="admin.users.refresh"
            label="Refresh users"
            isFetching={usersQuery.isFetching}
            onRefresh={() => void usersQuery.refetch()}
          />
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Directory</CardTitle>
          <CardDescription>
            Filter accounts by name or email address.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {/* Loading and errors render inside the table, so its search box never remounts mid-typing. */}
          <DataTable
            title="Users"
            rowNoun={{ singular: 'user', plural: 'users' }}
            columns={usersColumns}
            data={users}
            getRowId={(row) => row.id}
            serverSearch={{
              query: submittedQuery,
              onQueryChange: (query) => {
                setSubmittedQuery(query)
                pagination.reset()
              },
              placeholder: 'Search users',
              shortcut: { id: 'admin.users.search', label: 'Search users' },
            }}
            emptyState={
              usersQuery.isPending ? (
                <TableSkeleton columns={4} />
              ) : usersQuery.error ? (
                <StatusAlert
                  variant="destructive"
                  description={rpcErrorMessage(
                    usersQuery.error,
                    'Could not load users.',
                  )}
                />
              ) : (
                <EmptyState
                  icon={<UsersIcon />}
                  title="No matching users"
                  description={
                    submittedQuery
                      ? `No accounts matched "${submittedQuery}".`
                      : 'No user accounts exist yet.'
                  }
                />
              )
            }
            cursorPagination={{
              hasPrevious: pagination.hasPrevious,
              nextPageToken,
              onPrevious: pagination.goPrevious,
              onNext: pagination.goNext,
            }}
          />
        </CardContent>
      </Card>
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/users')({
  component: AdminUsersPage,
})
