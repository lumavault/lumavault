import * as React from 'react'
import { create } from '@bufbuild/protobuf'
import { FieldMaskSchema } from '@bufbuild/protobuf/wkt'
import {
  IamService,
  type HouseholdSummary,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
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
import { useViewer } from '@lumavault/ui/household'
import {
  createConnectQueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import {
  EditAllowanceDialog,
  type AllowanceUpdatePayload,
} from '#/components/admin/edit-allowance-dialog'
import {
  createHouseholdsColumns,
  HOUSEHOLDS_INITIAL_VISIBILITY,
} from '#/components/admin/households-columns'
import { HouseholdsStats } from '#/components/admin/households-stats'
import { RefreshButton } from '#/components/admin/refresh-button'
import { TableSkeleton } from '#/components/admin/table-skeleton'
import { useRefreshHousehold } from '#/components/household/use-refresh-household'
import { rpcErrorMessage } from '#/lib/format'
import { Building2Icon } from 'lucide-react'
import { toast } from 'sonner'

const PAGE_SIZE = 20

function AdminHouseholdsPage() {
  const viewer = useViewer()
  const queryClient = useQueryClient()
  const pagination = useCursorPagination()
  const refreshOwnHousehold = useRefreshHousehold()
  const [submittedQuery, setSubmittedQuery] = React.useState('')

  const householdsQuery = useQuery(
    IamService.method.listHouseholds,
    {
      query: submittedQuery,
      pageSize: PAGE_SIZE,
      pageToken: pagination.pageToken,
    },
    // Keeps the table, and its open full view, mounted while the next page loads.
    { placeholderData: (previous) => previous },
  )
  const updateAllowance = useMutation(
    IamService.method.updateHouseholdAllowance,
  )

  const [editing, setEditing] = React.useState<HouseholdSummary | null>(null)
  const [formError, setFormError] = React.useState<string | null>(null)

  async function handleSaveAllowance(payload: AllowanceUpdatePayload) {
    setFormError(null)
    try {
      await updateAllowance.mutateAsync({
        householdId: payload.householdId,
        allowance: {
          storageCapBytes: payload.storageCapBytes,
          enabledApps: payload.enabledApps,
          memberLimit: payload.memberLimit,
        },
        updateMask: create(FieldMaskSchema, { paths: payload.changedPaths }),
      })

      await queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: IamService.method.listHouseholds,
          cardinality: 'finite',
        }),
      })
      if (payload.householdId === viewer.household?.id) {
        await refreshOwnHousehold()
      }
      toast.success(`Updated allowance for ${payload.householdName}.`)
      setEditing(null)
    } catch (err) {
      setFormError(
        rpcErrorMessage(err, 'Could not update household allowance.'),
      )
    }
  }

  const households = React.useMemo(
    () =>
      (householdsQuery.data?.households ?? []).filter((item) =>
        Boolean(item.household),
      ),
    [householdsQuery.data?.households],
  )
  const nextPageToken = householdsQuery.data?.nextPageToken ?? ''

  const openEditor = React.useCallback((summary: HouseholdSummary) => {
    setFormError(null)
    setEditing(summary)
  }, [])

  const columns = React.useMemo(
    () => createHouseholdsColumns({ onEdit: openEditor }),
    [openEditor],
  )

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={Building2Icon}
        title="Households"
        description="Inspect every household on this server and adjust storage caps, enabled apps, and member limits."
        actions={
          <RefreshButton
            id="admin.households.refresh"
            label="Refresh households"
            isFetching={householdsQuery.isFetching}
            onRefresh={() => void householdsQuery.refetch()}
          />
        }
      />

      {householdsQuery.isSuccess ? (
        <HouseholdsStats
          households={households}
          partial={
            pagination.hasPrevious ||
            nextPageToken !== '' ||
            submittedQuery !== ''
          }
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>All households</CardTitle>
          <CardDescription>
            Lowering a cap or member limit below current usage only blocks new
            uploads or invites.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {/* Loading and errors render inside the table, so its search box never remounts mid-typing. */}
          <DataTable
            title="Households"
            rowNoun={{ singular: 'household', plural: 'households' }}
            columns={columns}
            data={households}
            getRowId={(row, index) => row.household?.id ?? String(index)}
            initialColumnVisibility={HOUSEHOLDS_INITIAL_VISIBILITY}
            onRowOpen={openEditor}
            serverSearch={{
              query: submittedQuery,
              onQueryChange: (query) => {
                setSubmittedQuery(query)
                pagination.reset()
              },
              placeholder: 'Search households or owners',
              shortcut: {
                id: 'admin.households.search',
                label: 'Search households',
              },
            }}
            emptyState={
              householdsQuery.isPending ? (
                <TableSkeleton columns={5} />
              ) : householdsQuery.error ? (
                <StatusAlert
                  variant="destructive"
                  description={rpcErrorMessage(
                    householdsQuery.error,
                    'Could not load households.',
                  )}
                />
              ) : submittedQuery ? (
                <EmptyState
                  icon={<Building2Icon />}
                  title="No matching households"
                  description={`No household or Owner matched "${submittedQuery}".`}
                />
              ) : (
                <EmptyState
                  icon={<Building2Icon />}
                  title="No households"
                  description="Households appear here once someone redeems a household invite."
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

      <EditAllowanceDialog
        household={editing}
        isPending={updateAllowance.isPending}
        error={formError}
        onClose={() => setEditing(null)}
        onSave={handleSaveAllowance}
      />
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/households')({
  component: AdminHouseholdsPage,
})
