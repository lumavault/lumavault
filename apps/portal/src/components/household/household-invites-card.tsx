import * as React from 'react'
import {
  IamService,
  Role,
  type MemberInvite,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { emailSchema } from '@lumavault/ui/auth'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { CopyLinkAlert } from '@lumavault/ui/components/ui/custom/copy-link-alert'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldDescription, FieldGroup } from '@lumavault/ui/components/ui/field'
import { DataTable } from '@lumavault/ui/data-table'
import { useAppForm } from '@lumavault/ui/form'
import { ASSIGNABLE_ROLE_ITEMS } from '@lumavault/ui/household'
import { copyText } from '@lumavault/ui/lib/clipboard'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { useShortcutAction } from '@lumavault/ui/shortcuts'
import { formatDate, rpcErrorMessage } from '#/lib/format'
import { AlertCircleIcon, CopyIcon, MailIcon, MailPlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'

import { INVITE_MEMBER_ACTION_ID, INVITE_ROW_NOUN } from './constants'
import { createPendingInvitesColumns } from './pending-invites-columns'
import { useRefreshHousehold } from './use-refresh-household'

const inviteMemberSchema = z.object({
  email: emailSchema,
  role: z.enum(Role),
})

interface CreatedInvite {
  url: string
  expiresAt?: MemberInvite['expiresAt']
}

function copyInviteLink(url: string) {
  return copyText(url, { success: 'Invite link copied.' })
}

export function HouseholdInvitesCard() {
  const membersQuery = useQuery(IamService.method.listMembers)
  const onRefresh = useRefreshHousehold()
  const pendingInvites = React.useMemo(
    () => membersQuery.data?.pendingInvites ?? [],
    [membersQuery.data?.pendingInvites],
  )
  const seatsRemaining = membersQuery.data?.seatsRemaining
  const inviteMember = useMutation(IamService.method.inviteMember)
  const cancelInvite = useMutation(IamService.method.cancelMemberInvite)
  const emailRef = React.useRef<HTMLInputElement>(null)

  const [inviteError, setInviteError] = React.useState<string | null>(null)
  const [createdInvite, setCreatedInvite] =
    React.useState<CreatedInvite | null>(null)

  const noSeats = seatsRemaining === 0
  const formDisabled = inviteMember.isPending || noSeats

  useShortcutAction({
    id: INVITE_MEMBER_ACTION_ID,
    label: 'Invite member',
    group: 'Actions',
    keys: 'c',
    icon: MailPlusIcon,
    keywords: ['add', 'member', 'email', 'person'],
    enabled: !noSeats,
    run: () => emailRef.current?.focus(),
  })
  useShortcutAction(
    createdInvite && {
      id: 'household.copy-invite-link',
      label: 'Copy last invite link',
      group: 'Actions',
      icon: CopyIcon,
      keywords: ['invite', 'url', 'share'],
      run: () => void copyInviteLink(createdInvite.url),
    },
  )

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
      setCreatedInvite(null)
    },
    onSubmit: async ({ value }) => {
      setInviteError(null)
      setCreatedInvite(null)
      try {
        const res = await inviteMember.mutateAsync({
          email: value.email,
          role: value.role,
        })
        form.reset({ email: '', role: value.role })
        setCreatedInvite({
          url: res.inviteUrl,
          expiresAt: res.invite?.expiresAt,
        })
        await onRefresh()
        toast.success('Member invite created and emailed.')
      } catch (err) {
        setInviteError(rpcErrorMessage(err, 'Could not create invite.'))
      }
    },
  })

  const handleCancelInvite = React.useCallback(
    async (inviteId: string) => {
      setInviteError(null)
      try {
        await cancelInvite.mutateAsync({ inviteId })
        await onRefresh()
        toast.success('Invite cancelled.')
      } catch (err) {
        setInviteError(rpcErrorMessage(err, 'Could not cancel invite.'))
      }
    },
    [cancelInvite, onRefresh],
  )

  const pendingColumns = React.useMemo(
    () =>
      createPendingInvitesColumns({
        isCancelling: cancelInvite.isPending,
        onCancel: (inviteId) => void handleCancelInvite(inviteId),
      }),
    [cancelInvite.isPending, handleCancelInvite],
  )

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col gap-1">
            <CardTitle>Invite members</CardTitle>
            <CardDescription>
              Invites are emailed and also give you a link you can copy.
            </CardDescription>
          </div>
          {seatsRemaining !== undefined ? (
            <Badge
              variant={seatsRemaining > 0 ? 'secondary' : 'destructive'}
              className="lv-num"
            >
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

        {createdInvite ? (
          <CopyLinkAlert
            icon={<MailPlusIcon />}
            title="Invite sent"
            description={
              createdInvite.expiresAt
                ? `The invite was emailed and expires ${formatDate(createdInvite.expiresAt)}. You can also share this link directly:`
                : 'The invite was emailed. You can also share this link directly:'
            }
            url={createdInvite.url}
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
          className="flex flex-col gap-2"
        >
          <form.AppForm>
            <FieldGroup className="sm:flex-row sm:items-start">
              <form.AppField name="email">
                {(field) => (
                  <field.TextField
                    ref={emailRef}
                    label="Email"
                    type="email"
                    icon={MailIcon}
                    placeholder="person@example.com"
                    autoComplete="off"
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
            <FieldDescription>
              Admins can invite people and change roles. Members use the
              household&apos;s apps and storage.
            </FieldDescription>
          </form.AppForm>
        </form>

        {pendingInvites.length > 0 ? (
          <div className="flex flex-col gap-2 pt-2">
            <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
              Pending invitations
            </h3>
            <DataTable
              title="Pending invitations"
              rowNoun={INVITE_ROW_NOUN}
              columns={pendingColumns}
              data={pendingInvites}
              getRowId={(row) => row.id}
            />
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
