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
import { CopyLinkAlert } from '@lumavault/ui/components/ui/custom/copy-link-alert'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { CreateInviteDialog } from '#/components/admin/create-invite-dialog'
import { HouseholdInvitesTable } from '#/components/admin/household-invites-table'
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

  const invites = invitesQuery.data?.invites ?? []

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Household invites"
        description="Invite people to create their own household with a preset storage cap and app allowance."
        actions={
          <Button type="button" onClick={() => setCreateOpen(true)}>
            <PlusIcon data-icon="inline-start" />
            New household invite
          </Button>
        }
      />

      {createdLink ? (
        <CopyLinkAlert
          icon={<MailPlusIcon />}
          title={`One-time invite link for ${createdLink.invite?.email ?? ''}`}
          description="This link was emailed and will not be shown again because the server only stores its hash. Copy it now if you want to share it directly."
          url={createdLink.inviteUrl}
          inputLabel="One-time household invite link"
          copiedMessage="Invite link copied."
        />
      ) : null}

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
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : invitesQuery.error ? (
            <StatusAlert
              variant="destructive"
              description={rpcErrorMessage(
                invitesQuery.error,
                'Could not load household invites.',
              )}
            />
          ) : invites.length === 0 ? (
            <EmptyState
              icon={<MailIcon />}
              title="No open household invites"
              description="Create an invite to let a new person start their own household."
            />
          ) : (
            <HouseholdInvitesTable
              invites={invites}
              onRevoke={setRevokeTarget}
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
