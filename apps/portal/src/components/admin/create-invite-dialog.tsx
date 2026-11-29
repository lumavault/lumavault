import * as React from 'react'
import {
  IamService,
  type CreateHouseholdInviteResponse,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { emailSchema } from '@lumavault/ui/auth'
import { Button } from '@lumavault/ui/components/ui/button'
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
import { useAppForm } from '@lumavault/ui/form'
import { useMutation } from '@lumavault/ui/rpc'
import { rpcErrorMessage } from '#/lib/format'
import { parseMemberLimit, parseStorageCapDraft } from '#/lib/storage-cap'
import { z } from 'zod'

import {
  AllowanceFields,
  allowanceSchema,
  defaultAllowanceValues,
} from './allowance-fields'

const createInviteSchema = z.object({
  email: emailSchema,
  allowance: allowanceSchema,
  note: z.string(),
})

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
  const [formError, setFormError] = React.useState<string | null>(null)

  const form = useAppForm({
    defaultValues: {
      email: '',
      allowance: defaultAllowanceValues,
      note: '',
    },
    validators: {
      onSubmit: createInviteSchema,
    },
    onSubmitInvalid: () => {
      setFormError(null)
    },
    onSubmit: async ({ value }) => {
      setFormError(null)
      const capBytes = parseStorageCapDraft(value.allowance.capDraft)
      const parsedLimit = parseMemberLimit(value.allowance.memberLimit)
      if (capBytes === null || parsedLimit === null) return

      try {
        const res = await createInvite.mutateAsync({
          email: value.email,
          allowance: {
            storageCapBytes: capBytes,
            enabledApps: value.allowance.enabledApps,
            memberLimit: parsedLimit,
          },
          note: value.note.trim(),
        })
        await onCreated(res)
      } catch (err) {
        setFormError(rpcErrorMessage(err, 'Could not create household invite.'))
      }
    },
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      {formError ? (
        <StatusAlert variant="destructive" description={formError} />
      ) : null}

      <form.AppForm>
        <FieldGroup>
          <form.AppField name="email">
            {(field) => (
              <field.TextField
                label="Email"
                type="email"
                placeholder="friend@example.com"
                disabled={createInvite.isPending}
              />
            )}
          </form.AppField>

          <AllowanceFields
            form={form}
            fields="allowance"
            disabled={createInvite.isPending}
          />

          <form.AppField name="note">
            {(field) => (
              <field.TextField
                label="Note (optional)"
                placeholder="For example, Parents"
                disabled={createInvite.isPending}
              />
            )}
          </form.AppField>
        </FieldGroup>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <form.SubmitButton loading={createInvite.isPending}>
            Create invite
          </form.SubmitButton>
        </DialogFooter>
      </form.AppForm>
    </form>
  )
}
