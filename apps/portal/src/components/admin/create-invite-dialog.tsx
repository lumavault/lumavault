import * as React from 'react'
import {
  IamService,
  type App,
  type CreateHouseholdInviteResponse,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { emailSchema } from '@lumavault/ui/auth'
import { Button } from '@lumavault/ui/components/ui/button'
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Input } from '@lumavault/ui/components/ui/input'
import { useMutation } from '@lumavault/ui/rpc'
import { rpcErrorMessage } from '#/lib/format'
import {
  ALL_APPS,
  parseMemberLimit,
  parseStorageCapDraft,
  type StorageCapDraft,
} from '#/lib/storage-cap'

import { AllowanceFields } from './allowance-fields'

export interface CreateInviteDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (res: CreateHouseholdInviteResponse) => Promise<void>
}

export function CreateInviteDialog({
  open,
  onOpenChange,
  onCreated,
}: CreateInviteDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New household invite</DialogTitle>
          <DialogDescription>
            Create a single-use invite bound to one email address.
          </DialogDescription>
        </DialogHeader>

        <CreateInviteForm
          onCreated={onCreated}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function CreateInviteForm({
  onCreated,
  onCancel,
}: {
  onCreated: (res: CreateHouseholdInviteResponse) => Promise<void>
  onCancel: () => void
}) {
  const createInvite = useMutation(IamService.method.createHouseholdInvite)

  const [email, setEmail] = React.useState('')
  const [capDraft, setCapDraft] = React.useState<StorageCapDraft>({
    unlimited: false,
    amount: '500',
    unit: 'GB',
  })
  const [enabledApps, setEnabledApps] = React.useState<App[]>([...ALL_APPS])
  const [memberLimit, setMemberLimit] = React.useState('4')
  const [note, setNote] = React.useState('')
  const [submitted, setSubmitted] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)

  const parsedEmail = emailSchema.safeParse(email)
  const capBytes = parseStorageCapDraft(capDraft)
  const parsedLimit = parseMemberLimit(memberLimit)

  // The email starts empty, so only flag it after the first submit attempt.
  const emailError =
    submitted && !parsedEmail.success
      ? (parsedEmail.error.issues[0]?.message ?? 'Enter a valid email address.')
      : null
  const capError =
    capBytes === null ? 'Enter a whole number greater than 0.' : null
  const appsError =
    enabledApps.length === 0 ? 'Select at least one enabled app.' : null
  const memberLimitError =
    parsedLimit === null
      ? 'Enter a whole number between 1 and 2,147,483,647.'
      : null

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    setFormError(null)
    if (
      !parsedEmail.success ||
      capBytes === null ||
      appsError ||
      parsedLimit === null
    ) {
      return
    }

    try {
      const res = await createInvite.mutateAsync({
        email: parsedEmail.data,
        allowance: {
          storageCapBytes: capBytes,
          enabledApps,
          memberLimit: parsedLimit,
        },
        note: note.trim(),
      })
      await onCreated(res)
    } catch (err) {
      setFormError(rpcErrorMessage(err, 'Could not create household invite.'))
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      noValidate
      className="flex flex-col gap-4"
    >
      {formError ? (
        <StatusAlert variant="destructive" description={formError} />
      ) : null}

      <FieldGroup>
        <FormField id="invite-create-email" label="Email" error={emailError}>
          <Input
            id="invite-create-email"
            type="email"
            placeholder="friend@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={Boolean(emailError) || undefined}
          />
        </FormField>

        <AllowanceFields
          idPrefix="invite"
          capDraft={capDraft}
          onCapChange={setCapDraft}
          enabledApps={enabledApps}
          onEnabledAppsChange={setEnabledApps}
          capError={capError}
          appsError={appsError}
          memberLimit={memberLimit}
          onMemberLimitChange={setMemberLimit}
          memberLimitError={memberLimitError}
        />

        <FormField id="invite-note" label="Note (optional)">
          <Input
            id="invite-note"
            placeholder="For example, Parents"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </FormField>
      </FieldGroup>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <LoadingButton type="submit" loading={createInvite.isPending}>
          Create invite
        </LoadingButton>
      </DialogFooter>
    </form>
  )
}
