import * as React from 'react'
import {
  IamService,
  Role,
  type Member,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { DataTable } from '@lumavault/ui/data-table'
import { roleLabel, useViewer } from '@lumavault/ui/household'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { useShortcutAction } from '@lumavault/ui/shortcuts'
import { rpcErrorMessage } from '#/lib/format'
import { CrownIcon, RefreshCwIcon, UserRoundMinusIcon } from 'lucide-react'
import { toast } from 'sonner'

import { MEMBER_ROW_NOUN, MEMBERS_INITIAL_COLUMN_VISIBILITY } from './constants'
import { createHouseholdMembersColumns } from './household-members-columns'
import { SeatMeter } from './seat-meter'
import { useRefreshHousehold } from './use-refresh-household'

export function HouseholdMembersCard() {
  const viewer = useViewer()
  const membersQuery = useQuery(IamService.method.listMembers)
  const onRefresh = useRefreshHousehold()
  const householdName = viewer.household?.name ?? ''
  const memberLimit = viewer.household?.allowance?.memberLimit ?? 0
  const members = React.useMemo(
    () =>
      (membersQuery.data?.members ?? []).filter((member) =>
        Boolean(member.user),
      ),
    [membersQuery.data?.members],
  )
  const pendingCount = membersQuery.data?.pendingInvites.length ?? 0
  const updateRole = useMutation(IamService.method.updateMemberRole)
  const transferOwnership = useMutation(IamService.method.transferOwnership)

  const [actionError, setActionError] = React.useState<string | null>(null)
  const [transferTarget, setTransferTarget] = React.useState<Member | null>(
    null,
  )
  const [selfDemoteOpen, setSelfDemoteOpen] = React.useState(false)

  useShortcutAction({
    id: 'household.refresh',
    label: 'Refresh household',
    group: 'Actions',
    keys: 'r',
    icon: RefreshCwIcon,
    keywords: ['reload', 'members', 'seats'],
    enabled: !membersQuery.isFetching,
    run: () => {
      void onRefresh({ throwOnError: true }).then(
        () => toast.success('Household refreshed.'),
        () => toast.error('Could not refresh household.'),
      )
    },
  })
  useShortcutAction(
    viewer.role === Role.ADMIN && {
      id: 'household.step-down',
      label: 'Step down to Member',
      group: 'Actions',
      icon: UserRoundMinusIcon,
      keywords: ['role', 'demote', 'admin'],
      run: () => setSelfDemoteOpen(true),
    },
  )

  const handleRoleChange = React.useCallback(
    async (member: Member, nextRole: Role | null) => {
      if (!member.user || nextRole === null || nextRole === member.role) return

      if (
        member.user.id === viewer.user?.id &&
        viewer.role === Role.ADMIN &&
        nextRole === Role.MEMBER
      ) {
        setSelfDemoteOpen(true)
        return
      }

      setActionError(null)
      try {
        await updateRole.mutateAsync({
          userId: member.user.id,
          role: nextRole,
        })
        await onRefresh()
        toast.success(
          `Updated ${member.user.name}'s role to ${roleLabel(nextRole)}.`,
        )
      } catch (err) {
        setActionError(rpcErrorMessage(err, 'Could not update member role.'))
      }
    },
    [viewer.user?.id, viewer.role, updateRole, onRefresh],
  )

  const columns = React.useMemo(
    () =>
      createHouseholdMembersColumns({
        viewerUserId: viewer.user?.id,
        isHouseholdAdmin: viewer.isHouseholdAdmin,
        isHouseholdOwner: viewer.isHouseholdOwner,
        isUpdatingRole: updateRole.isPending,
        onRoleChange: (member, nextRole) =>
          void handleRoleChange(member, nextRole),
        onRequestTransfer: setTransferTarget,
      }),
    [
      viewer.user?.id,
      viewer.isHouseholdAdmin,
      viewer.isHouseholdOwner,
      updateRole.isPending,
      handleRoleChange,
    ],
  )

  async function handleConfirmSelfDemote() {
    if (!viewer.user) return
    setActionError(null)
    try {
      await updateRole.mutateAsync({
        userId: viewer.user.id,
        role: Role.MEMBER,
      })
      setSelfDemoteOpen(false)
      await onRefresh()
      toast.success('Your role has been changed to Member.')
    } catch (err) {
      setSelfDemoteOpen(false)
      setActionError(rpcErrorMessage(err, 'Could not update your role.'))
    }
  }

  async function handleConfirmTransfer() {
    if (!transferTarget?.user) return
    setActionError(null)
    try {
      await transferOwnership.mutateAsync({
        userId: transferTarget.user.id,
      })
      const newOwnerName = transferTarget.user.name
      setTransferTarget(null)
      await onRefresh()
      toast.success(`Transferred ownership to ${newOwnerName}.`)
    } catch (err) {
      setTransferTarget(null)
      setActionError(rpcErrorMessage(err, 'Could not transfer ownership.'))
    }
  }

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-col gap-1">
              <CardTitle>Members</CardTitle>
              <CardDescription className="flex flex-wrap items-center gap-2">
                {membersQuery.data ? (
                  <SeatMeter
                    used={members.length}
                    pending={pendingCount}
                    limit={memberLimit}
                  />
                ) : null}
                <span className="lv-num">
                  {members.length} of {memberLimit} seats in use
                  {pendingCount > 0 ? ` (${pendingCount} pending)` : ''}
                </span>
              </CardDescription>
            </div>
            <Badge variant="outline">
              {viewer.isHouseholdOwner ? (
                <CrownIcon data-icon="inline-start" />
              ) : null}
              {roleLabel(viewer.role)}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {actionError ? (
            <StatusAlert variant="destructive" description={actionError} />
          ) : null}

          {membersQuery.isPending ? (
            <div className="flex flex-col gap-3 rounded-md border p-3">
              {[0, 1].map((index) => (
                <div key={index} className="flex items-center gap-2.5">
                  <Skeleton className="size-6 rounded-full" />
                  <div className="flex flex-1 flex-col gap-1.5">
                    <Skeleton className="h-3 w-32" />
                    <Skeleton className="h-2.5 w-44" />
                  </div>
                  <Skeleton className="h-5 w-16" />
                </div>
              ))}
            </div>
          ) : membersQuery.error ? (
            <StatusAlert
              variant="destructive"
              description={rpcErrorMessage(
                membersQuery.error,
                'Could not load members.',
              )}
            />
          ) : (
            <DataTable
              title="Household members"
              rowNoun={MEMBER_ROW_NOUN}
              columns={columns}
              data={members}
              initialColumnVisibility={MEMBERS_INITIAL_COLUMN_VISIBILITY}
              getRowId={(row, index) => row.user?.id ?? String(index)}
            />
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(transferTarget)}
        onOpenChange={(open) => {
          if (!open) setTransferTarget(null)
        }}
        title="Transfer household ownership?"
        description={`${transferTarget?.user?.name ?? ''} will become the Owner of ${householdName}, and your role will change to Admin. Only the new Owner can transfer ownership back.`}
        confirmLabel="Transfer ownership"
        isPending={transferOwnership.isPending}
        onConfirm={() => void handleConfirmTransfer()}
      />

      <ConfirmDialog
        open={selfDemoteOpen}
        onOpenChange={setSelfDemoteOpen}
        title="Step down from Admin?"
        description={`Changing your own role to Member removes your ability to invite members or manage roles in ${householdName}.`}
        confirmLabel="Become Member"
        isPending={updateRole.isPending}
        onConfirm={() => void handleConfirmSelfDemote()}
      />
    </>
  )
}
