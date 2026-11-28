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
import {
  CursorPagination,
  useCursorPagination,
} from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useViewer, viewerQueryKey } from '@lumavault/ui/household'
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
import { HouseholdsTable } from '#/components/admin/households-table'
import { rpcErrorMessage } from '#/lib/format'
import { toast } from 'sonner'

const PAGE_SIZE = 20

function AdminHouseholdsPage() {
  const viewer = useViewer()
  const queryClient = useQueryClient()
  const pagination = useCursorPagination()

  const householdsQuery = useQuery(IamService.method.listHouseholds, {
    pageSize: PAGE_SIZE,
    pageToken: pagination.pageToken,
  })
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
        await queryClient.invalidateQueries({ queryKey: viewerQueryKey() })
      }
      toast.success(`Updated allowance for ${payload.householdName}.`)
      setEditing(null)
    } catch (err) {
      setFormError(
        rpcErrorMessage(err, 'Could not update household allowance.'),
      )
    }
  }

  const households = householdsQuery.data?.households ?? []
  const nextPageToken = householdsQuery.data?.nextPageToken ?? ''

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Households"
        description="Inspect every household on this server and adjust storage caps, enabled apps, and member limits."
      />

      <Card>
        <CardHeader>
          <CardTitle>All households</CardTitle>
          <CardDescription>
            Lowering a cap or member limit below current usage only blocks new
            uploads or invites.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {householdsQuery.isPending ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : householdsQuery.error ? (
            <StatusAlert
              variant="destructive"
              description={rpcErrorMessage(
                householdsQuery.error,
                'Could not load households.',
              )}
            />
          ) : (
            <HouseholdsTable
              households={households}
              onEdit={(summary) => {
                setFormError(null)
                setEditing(summary)
              }}
            />
          )}
          <CursorPagination
            hasPrevious={pagination.hasPrevious}
            nextPageToken={nextPageToken}
            onPrevious={pagination.goPrevious}
            onNext={pagination.goNext}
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
