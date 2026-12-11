import * as React from 'react'
import {
  IamService,
  type CreateHouseholdInviteResponse,
  type HouseholdInvite,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { ShortcutButton } from '@lumavault/ui/components/ui/custom/shortcut-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { DataTable } from '@lumavault/ui/data-table'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { CreateInviteDialog } from '#/components/admin/create-invite-dialog'
import { CreatedInviteLink } from '#/components/admin/created-invite-link'
import { createHouseholdInvitesColumns } from '#/components/admin/household-invites-columns'
import { InvitesStats } from '#/components/admin/invites-stats'
import { RefreshButton } from '#/components/admin/refresh-button'
import { TableSkeleton } from '#/components/admin/table-skeleton'
import { rpcErrorMessage } from '#/lib/format'
import { MailIcon, MailPlusIcon, PlusIcon } from 'lucide-react'
import { toast } from 'sonner'

function AdminInvitesPage() {
  const invitesQuery = useQuery(IamService.method.listHouseholdInvites)
  const revokeInvite = useMutation(IamService.method.revokeHouseholdInvite)

  const [createOpen, setCreateOpen] = React.useState(false)
  const [createdLink, setCreatedLink] =
    React.useState<CreateHouseholdInviteResponse | null>(null)
  const [revokeTarget, setRevokeTarget] =
    React.useState<HouseholdInvite | null>(null)

  async function handleCreated(res: CreateHouseholdInviteResponse) {
    setCreateOpen(false)
    setCreatedLink(res)
    await invitesQuery.refetch()
    toast.success('Household invite created and emailed.')
  }

  async function handleConfirmRevoke() {
    if (!revokeTarget) return
    const revokedId = revokeTarget.id
    try {
      await revokeInvite.mutateAsync({ inviteId: revokedId })
      setRevokeTarget(null)
      setCreatedLink((prev) => (prev?.invite?.id === revokedId ? null : prev))
      await invitesQuery.refetch()
      toast.success('Household invite revoked.')
    } catch (err) {
      setRevokeTarget(null)
      toast.error(rpcErrorMessage(err, 'Could not revoke invite.'))
    }
  }

  const invites = React.useMemo(
    () => invitesQuery.data?.invites ?? [],
    [invitesQuery.data?.invites],
  )

  const columns = React.useMemo(
    () => createHouseholdInvitesColumns({ onRevoke: setRevokeTarget }),
    [],
  )

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={MailIcon}
        title="Household invites"
        description="Invite people to create their own household with a preset storage cap and app allowance."
        actions={
          <>
            <RefreshButton
              id="admin.invites.refresh"
              label="Refresh household invites"
              isFetching={invitesQuery.isFetching}
              onRefresh={() => void invitesQuery.refetch()}
            />
            <ShortcutButton
              shortcut={{
                id: 'admin.invites.create',
                label: 'New household invite',
                keys: 'c',
                icon: MailPlusIcon,
                keywords: ['invite', 'household', 'create'],
              }}
              onClick={() => setCreateOpen(true)}
            >
              <PlusIcon data-icon="inline-start" />
              New household invite
            </ShortcutButton>
          </>
        }
      />

      {createdLink ? (
        <CreatedInviteLink
          email={createdLink.invite?.email ?? ''}
          url={createdLink.inviteUrl}
          onDismiss={() => setCreatedLink(null)}
        />
      ) : null}

      {invitesQuery.isSuccess ? <InvitesStats invites={invites} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>Open invites</CardTitle>
          <CardDescription>
            Active household creation links that have not been redeemed,
            revoked, or expired.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {invitesQuery.isPending ? (
            <TableSkeleton columns={6} />
          ) : invitesQuery.error ? (
            <StatusAlert
              variant="destructive"
              description={rpcErrorMessage(
                invitesQuery.error,
                'Could not load household invites.',
              )}
            />
          ) : (
            <DataTable
              title="Household invites"
              rowNoun={{ singular: 'invite', plural: 'invites' }}
              columns={columns}
              data={invites}
              getRowId={(row) => row.id}
              emptyState={
                <EmptyState
                  icon={<MailIcon />}
                  title="No open household invites"
                  description="Create an invite to let a new person start their own household."
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCreateOpen(true)}
                  >
                    <MailPlusIcon data-icon="inline-start" />
                    Create an invite
                  </Button>
                </EmptyState>
              }
            />
          )}
        </CardContent>
      </Card>

      <CreateInviteDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={handleCreated}
      />

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null)
        }}
        title="Revoke household invite?"
        description={`The invite link sent to ${revokeTarget?.email ?? ''} will stop working immediately.`}
        confirmLabel="Revoke invite"
        confirmVariant="destructive"
        isPending={revokeInvite.isPending}
        onConfirm={() => void handleConfirmRevoke()}
      />
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/invites')({
  component: AdminInvitesPage,
})
