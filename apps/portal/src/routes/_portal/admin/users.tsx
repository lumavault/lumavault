import * as React from 'react'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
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
import { Input } from '@lumavault/ui/components/ui/input'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { DataTable } from '@lumavault/ui/data-table'
import { useAppForm } from '@lumavault/ui/form'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { usersColumns } from '#/components/admin/users-columns'
import { rpcErrorMessage } from '#/lib/format'
import { SearchIcon, UsersIcon } from 'lucide-react'

const PAGE_SIZE = 20

function AdminUsersPage() {
  const [submittedQuery, setSubmittedQuery] = React.useState('')
  const pagination = useCursorPagination()

  const searchForm = useAppForm({
    defaultValues: { query: '' },
    onSubmit: ({ value }) => {
      setSubmittedQuery(value.query.trim())
      pagination.reset()
    },
  })

  const usersQuery = useQuery(IamService.method.listUsers, {
    query: submittedQuery,
    pageSize: PAGE_SIZE,
    pageToken: pagination.pageToken,
  })

  function handleClearSearch() {
    searchForm.reset()
    setSubmittedQuery('')
    pagination.reset()
  }

  const users = React.useMemo(
    () => usersQuery.data?.users ?? [],
    [usersQuery.data?.users],
  )
  const nextPageToken = usersQuery.data?.nextPageToken ?? ''

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Users"
        description="Browse and search all accounts on this LumaVault server."
      />

      <Card>
        <CardHeader>
          <CardTitle>Directory</CardTitle>
          <CardDescription>
            Filter accounts by name or email address.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void searchForm.handleSubmit()
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <searchForm.Field name="query">
              {(field) => (
                <Input
                  name={field.name}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder="Search by name or email"
                  aria-label="Search users"
                  className="max-w-sm"
                />
              )}
            </searchForm.Field>
            <Button type="submit" variant="outline">
              <SearchIcon data-icon="inline-start" />
              Search
            </Button>
            {submittedQuery ? (
              <Button type="button" variant="ghost" onClick={handleClearSearch}>
                Clear
              </Button>
            ) : null}
          </form>

          {usersQuery.isPending ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : usersQuery.error ? (
            <StatusAlert
              variant="destructive"
              description={rpcErrorMessage(
                usersQuery.error,
                'Could not load users.',
              )}
            />
          ) : (
            <DataTable
              columns={usersColumns}
              data={users}
              getRowId={(row) => row.id}
              emptyState={
                <EmptyState
                  icon={<UsersIcon />}
                  title="No matching users"
                  description={
                    submittedQuery
                      ? `No accounts matched "${submittedQuery}".`
                      : 'No user accounts exist yet.'
                  }
                />
              }
              cursorPagination={{
                hasPrevious: pagination.hasPrevious,
                nextPageToken,
                onPrevious: pagination.goPrevious,
                onNext: pagination.goNext,
              }}
            />
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/users')({
  component: AdminUsersPage,
})
