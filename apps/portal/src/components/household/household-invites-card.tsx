import * as React from 'react'
import { IamService, Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { emailSchema } from '@lumavault/ui/auth'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { CopyLinkAlert } from '@lumavault/ui/components/ui/custom/copy-link-alert'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumavault/ui/components/ui/table'
import { useAppForm } from '@lumavault/ui/form'
import { ASSIGNABLE_ROLE_ITEMS, roleLabel } from '@lumavault/ui/household'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { formatDate, rpcErrorMessage } from '#/lib/format'
import { AlertCircleIcon, MailPlusIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'

import { useRefreshHousehold } from './use-refresh-household'

const inviteMemberSchema = z.object({
  email: emailSchema,
  role: z.enum(Role),
})

export function HouseholdInvitesCard() {
  const membersQuery = useQuery(IamService.method.listMembers)
  const onRefresh = useRefreshHousehold()
  const pendingInvites = membersQuery.data?.pendingInvites ?? []
  const seatsRemaining = membersQuery.data?.seatsRemaining
  const inviteMember = useMutation(IamService.method.inviteMember)
  const cancelInvite = useMutation(IamService.method.cancelMemberInvite)

  const [inviteError, setInviteError] = React.useState<string | null>(null)
  const [createdInviteUrl, setCreatedInviteUrl] = React.useState<string | null>(
    null,
  )

  const noSeats = seatsRemaining === 0
  const formDisabled = inviteMember.isPending || noSeats

  const form = useAppForm({
    defaultValues: {
      email: '',
      role: Role.MEMBER as Role,
    },
    validators: {
      onSubmit: inviteMemberSchema,
    },
    onSubmitInvalid: () => {
      setInviteError(null)
      setCreatedInviteUrl(null)
    },
    onSubmit: async ({ value }) => {
      setInviteError(null)
      setCreatedInviteUrl(null)
      try {
        const res = await inviteMember.mutateAsync({
          email: value.email,
          role: value.role,
        })
        form.reset({ email: '', role: value.role })
        setCreatedInviteUrl(res.inviteUrl)
        await onRefresh()
        toast.success('Member invite created and emailed.')
      } catch (err) {
        setInviteError(rpcErrorMessage(err, 'Could not create invite.'))
      }
    },
  })

  async function handleCancelInvite(inviteId: string) {
    setInviteError(null)
    try {
      await cancelInvite.mutateAsync({ inviteId })
      await onRefresh()
      toast.success('Invite cancelled.')
    } catch (err) {
      setInviteError(rpcErrorMessage(err, 'Could not cancel invite.'))
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div>
            <CardTitle>Invite members</CardTitle>
            <CardDescription>
              Invites are emailed and also give you a link you can copy.
            </CardDescription>
          </div>
          {seatsRemaining !== undefined ? (
            <Badge variant={seatsRemaining > 0 ? 'secondary' : 'destructive'}>
              {seatsRemaining === 1
                ? '1 seat remaining'
                : `${seatsRemaining} seats remaining`}
            </Badge>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {inviteError ? (
          <StatusAlert variant="destructive" description={inviteError} />
        ) : null}

        {noSeats ? (
          <StatusAlert
            icon={<AlertCircleIcon />}
            title="No seats remaining"
            description="Cancel a pending invite or ask the server owner to raise your household member limit before inviting someone new."
          />
        ) : null}

        {createdInviteUrl ? (
          <CopyLinkAlert
            icon={<MailPlusIcon />}
            title="Invite sent"
            description="The invite was emailed. You can also share this link directly:"
            url={createdInviteUrl}
            inputLabel="Member invite link"
            copiedMessage="Invite link copied."
          />
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
          noValidate
        >
          <form.AppForm>
            <FieldGroup className="sm:flex-row sm:items-start">
              <form.AppField name="email">
                {(field) => (
                  <field.TextField
                    label="Email"
                    type="email"
                    placeholder="person@example.com"
                    disabled={formDisabled}
                    fieldClassName="flex-1"
                  />
                )}
              </form.AppField>

              <form.AppField name="role">
                {(field) => (
                  <field.SelectField
                    label="Role"
                    items={ASSIGNABLE_ROLE_ITEMS}
                    disabled={formDisabled}
                    fieldClassName="sm:w-36"
                  />
                )}
              </form.AppField>

              <div className="flex flex-col gap-2 sm:w-auto">
                <span
                  aria-hidden="true"
                  className="hidden text-xs/relaxed leading-snug font-medium select-none sm:invisible sm:block"
                >
                  &nbsp;
                </span>
                <form.SubmitButton
                  loading={inviteMember.isPending}
                  disabled={noSeats}
                  icon={<MailPlusIcon data-icon="inline-start" />}
                >
                  Send invite
                </form.SubmitButton>
              </div>
            </FieldGroup>
          </form.AppForm>
        </form>

        {pendingInvites.length > 0 ? (
          <div className="flex flex-col gap-2 pt-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              Pending invitations
            </h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pendingInvites.map((invite) => (
                  <TableRow key={invite.id}>
                    <TableCell className="font-medium">
                      {invite.email}
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary">
                        {roleLabel(invite.role)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(invite.expiresAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={cancelInvite.isPending}
                        onClick={() => void handleCancelInvite(invite.id)}
                        aria-label={`Cancel invite for ${invite.email}`}
                      >
                        <XIcon data-icon="inline-start" />
                        Cancel
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
