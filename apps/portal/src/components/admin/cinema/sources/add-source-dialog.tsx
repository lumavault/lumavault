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
import { useMutation } from '@lumavault/ui/rpc'
import { rpcErrorMessage } from '#/lib/format'
import { LinkIcon } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'

const addSourceSchema = z.object({
  manifestUrl: z.url('Enter the full manifest link, starting with https://.'),
})

interface AddSourceDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdded: () => void
}

export function AddSourceDialog({
  open,
  onOpenChange,
  onAdded,
}: AddSourceDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a source</DialogTitle>
          <DialogDescription>
            Paste the manifest link of a source add-on. It is checked and named
            after its manifest when saved.
          </DialogDescription>
        </DialogHeader>
        <AddSourceForm
          onAdded={() => {
            onAdded()
            onOpenChange(false)
          }}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function AddSourceForm({
  onAdded,
  onCancel,
}: {
  onAdded: () => void
  onCancel: () => void
}) {
  const addSource = useMutation(CinemaSourcesService.method.addSource)
  const [formError, setFormError] = React.useState<string | null>(null)

  const form = useAppForm({
    defaultValues: { manifestUrl: '' },
    validators: { onSubmit: addSourceSchema },
    onSubmitInvalid: () => setFormError(null),
    onSubmit: async ({ value }) => {
      setFormError(null)
      try {
        const res = await addSource.mutateAsync({
          manifestUrl: value.manifestUrl.trim(),
        })
        toast.success(`Added ${res.source?.name ?? 'the source'}.`)
        onAdded()
      } catch (err) {
        setFormError(rpcErrorMessage(err, 'Could not add the source.'))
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
          <form.AppField name="manifestUrl">
            {(field) => (
              <field.TextField
                label="Manifest link"
                type="url"
                placeholder="https://example.com/manifest.json"
                icon={LinkIcon}
                disabled={addSource.isPending}
              />
            )}
          </form.AppField>
        </FieldGroup>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <form.SubmitButton loading={addSource.isPending}>
            Add source
          </form.SubmitButton>
        </DialogFooter>
      </form.AppForm>
    </form>
  )
}
