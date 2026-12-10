import * as React from 'react'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import {
  ApiKeyKind,
  IamService,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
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
import { z } from 'zod'

const DEFAULT_EXPIRY_MONTHS = 6

const KIND_ITEMS = [
  { value: ApiKeyKind.DOWNLOADER, label: 'Downloader' },
  { value: ApiKeyKind.SUPER_ADMIN, label: 'Super-Admin' },
] as const

const KIND_DESCRIPTIONS: Partial<Record<ApiKeyKind, string>> = {
  [ApiKeyKind.DOWNLOADER]:
    'Can only fetch download jobs and store what it downloads. Use this for the downloader.',
  [ApiKeyKind.SUPER_ADMIN]:
    'Has your full Super-Admin power. Use it only for tools you trust, such as Cinema ingest.',
}

const createApiKeySchema = z
  .object({
    kind: z
      .enum(ApiKeyKind)
      .nullable()
      .refine((k) => k === ApiKeyKind.DOWNLOADER || k === ApiKeyKind.SUPER_ADMIN, {
        message: 'Pick a kind.',
      }),
    name: z
      .string()
      .trim()
      .min(1, 'Enter a name.')
      .max(50, 'Use 50 characters or fewer.'),
    description: z.string().max(500, 'Use 500 characters or fewer.'),
    expiresAt: z.date().nullable(),
    neverExpires: z.boolean(),
  })
  .refine((v) => v.neverExpires || v.expiresAt !== null, {
    message: 'Pick an expiry date.',
    path: ['expiresAt'],
  })

function defaultExpiry(): Date {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  date.setMonth(date.getMonth() + DEFAULT_EXPIRY_MONTHS)
  return date
}

// The picker returns midnight, so the key lasts through the whole chosen day.
function endOfDay(date: Date): Date {
  const end = new Date(date)
  end.setHours(23, 59, 59, 999)
  return end
}

export interface CreateApiKeyDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (key: string) => Promise<void>
}

export function CreateApiKeyDialog({
  open,
  onOpenChange,
  onCreated,
}: CreateApiKeyDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New API key</DialogTitle>
          <DialogDescription>
            A long-lived key that lets a tool sign in as you. A downloader key
            reaches only what the downloader needs.
          </DialogDescription>
        </DialogHeader>

        <CreateApiKeyForm
          onCreated={onCreated}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function CreateApiKeyForm({
  onCreated,
  onCancel,
}: {
  onCreated: (key: string) => Promise<void>
  onCancel: () => void
}) {
  const createApiKey = useMutation(IamService.method.createApiKey)
  const [formError, setFormError] = React.useState<string | null>(null)

  const form = useAppForm({
    defaultValues: {
      kind: null as ApiKeyKind | null,
      name: '',
      description: '',
      expiresAt: defaultExpiry() as Date | null,
      neverExpires: false,
    },
    validators: {
      onSubmit: createApiKeySchema,
    },
    onSubmitInvalid: () => {
      setFormError(null)
    },
    onSubmit: async ({ value }) => {
      setFormError(null)
      const expiresAt =
        value.neverExpires || !value.expiresAt
          ? undefined
          : timestampFromDate(endOfDay(value.expiresAt))
      try {
        const res = await createApiKey.mutateAsync({
          kind: value.kind ?? ApiKeyKind.UNSPECIFIED,
          name: value.name.trim(),
          description: value.description.trim(),
          expiresAt,
        })
        await onCreated(res.key)
      } catch (err) {
        setFormError(rpcErrorMessage(err, 'Could not create API key.'))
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
          <form.AppField
            name="kind"
            listeners={{
              // A hands-free downloader should not stop on its own, so its key starts without an expiry.
              onChange: ({ value }) => {
                if (value === ApiKeyKind.DOWNLOADER) {
                  form.setFieldValue('neverExpires', true)
                }
              },
            }}
          >
            {(field) => (
              <field.SelectField
                label="Kind"
                placeholder="Choose a kind"
                items={KIND_ITEMS}
                description={
                  field.state.value === null
                    ? undefined
                    : KIND_DESCRIPTIONS[field.state.value]
                }
                disabled={createApiKey.isPending}
              />
            )}
          </form.AppField>

          <form.AppField name="name">
            {(field) => (
              <field.TextField
                label="Name"
                placeholder="For example, Cinema ingest"
                disabled={createApiKey.isPending}
              />
            )}
          </form.AppField>

          <form.AppField name="description">
            {(field) => (
              <field.TextareaField
                label="Description (optional)"
                disabled={createApiKey.isPending}
              />
            )}
          </form.AppField>

          <form.Subscribe selector={(state) => state.values.neverExpires}>
            {(neverExpires) =>
              neverExpires ? null : (
                <form.AppField name="expiresAt">
                  {(field) => (
                    <field.DateField
                      label="Expires"
                      disablePast
                      disabled={createApiKey.isPending}
                    />
                  )}
                </form.AppField>
              )
            }
          </form.Subscribe>

          <form.AppField name="neverExpires">
            {(field) => (
              <field.CheckboxField
                label="Never expires"
                disabled={createApiKey.isPending}
              />
            )}
          </form.AppField>
        </FieldGroup>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <form.SubmitButton loading={createApiKey.isPending}>
            Create key
          </form.SubmitButton>
        </DialogFooter>
      </form.AppForm>
    </form>
  )
}
