import * as React from 'react'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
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
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { useMutation } from '@lumavault/ui/rpc'
import {
  STORAGE_EVICTION_START_PERCENT,
  STORAGE_EVICTION_TARGET_PERCENT,
} from '#/components/admin/cinema/constants'
import { rpcErrorMessage } from '#/lib/format'
import { CAP_UNIT_BYTES, parseStorageCapDraft } from '#/lib/storage-cap'
import { HardDriveIcon } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'

const GIB = CAP_UNIT_BYTES.GB
const DEFAULT_CAP_GIB = '500'

function parseCapGib(raw: string): bigint | null {
  return parseStorageCapDraft({ unlimited: false, amount: raw, unit: 'GB' })
}

const storageCapSchema = z
  .object({ noCap: z.boolean(), capGib: z.string() })
  .refine((value) => value.noCap || parseCapGib(value.capGib) !== null, {
    message: 'Enter a whole number of GiB greater than 0.',
    path: ['capGib'],
  })

function capToGib(capBytes: bigint | undefined): string {
  if (capBytes === undefined) return DEFAULT_CAP_GIB
  const gib = (capBytes + GIB / 2n) / GIB
  return (gib > 0n ? gib : 1n).toString()
}

interface EditStorageCapDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  capBytes: bigint | undefined
  onSaved: () => void
}

export function EditStorageCapDialog({
  open,
  onOpenChange,
  capBytes,
  onSaved,
}: EditStorageCapDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit storage cap</DialogTitle>
          <DialogDescription>
            {`Past ${STORAGE_EVICTION_START_PERCENT}% of the cap, the coldest titles are evicted until usage is under ${STORAGE_EVICTION_TARGET_PERCENT}%. At the cap, new requests and hand uploads are refused.`}
          </DialogDescription>
        </DialogHeader>
        <EditStorageCapForm
          capBytes={capBytes}
          onSaved={() => {
            onSaved()
            onOpenChange(false)
          }}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function EditStorageCapForm({
  capBytes,
  onSaved,
  onCancel,
}: {
  capBytes: bigint | undefined
  onSaved: () => void
  onCancel: () => void
}) {
  const setCap = useMutation(CinemaSourcesService.method.setLibraryStorageCap)
  const [formError, setFormError] = React.useState<string | null>(null)

  const form = useAppForm({
    defaultValues: {
      noCap: capBytes === undefined,
      capGib: capToGib(capBytes),
    },
    validators: { onSubmit: storageCapSchema },
    onSubmitInvalid: () => setFormError(null),
    onSubmit: async ({ value }) => {
      setFormError(null)
      const next = value.noCap ? undefined : parseCapGib(value.capGib)
      try {
        await setCap.mutateAsync({ capBytes: next ?? undefined })
        toast.success(
          next ? `Cap set to ${formatBytes(next)}.` : 'Cap removed.',
        )
        onSaved()
      } catch (err) {
        setFormError(rpcErrorMessage(err, 'Could not save the cap.'))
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
          <form.AppField name="noCap">
            {(field) => (
              <field.CheckboxField
                label="No cap"
                description="Nothing is evicted and nothing is refused for space."
                disabled={setCap.isPending}
              />
            )}
          </form.AppField>
          <form.Subscribe selector={(state) => state.values.noCap}>
            {(noCap) => (
              <form.AppField name="capGib">
                {(field) => (
                  <field.TextField
                    label="Cap (GiB)"
                    inputMode="numeric"
                    icon={HardDriveIcon}
                    className="lv-num"
                    disabled={noCap || setCap.isPending}
                  />
                )}
              </form.AppField>
            )}
          </form.Subscribe>
        </FieldGroup>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <form.SubmitButton loading={setCap.isPending}>
            Save cap
          </form.SubmitButton>
        </DialogFooter>
      </form.AppForm>
    </form>
  )
}
