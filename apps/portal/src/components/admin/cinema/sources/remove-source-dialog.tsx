import {
  CinemaSourcesService,
  type Source,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { useMutation } from '@lumavault/ui/rpc'
import { rpcErrorMessage } from '#/lib/format'
import { toast } from 'sonner'

interface RemoveSourceDialogProps {
  /** Source to remove. The dialog is open while this is set. */
  source: Source | null
  onRemoved: () => void
  onClose: () => void
}

export function RemoveSourceDialog({
  source,
  onRemoved,
  onClose,
}: RemoveSourceDialogProps) {
  const remove = useMutation(CinemaSourcesService.method.removeSource)

  async function removeSource(target: Source) {
    try {
      await remove.mutateAsync({ sourceId: target.id })
      toast.success(`Removed ${target.name}.`)
      onRemoved()
      onClose()
    } catch (err) {
      toast.error(`Could not remove ${target.name}.`, {
        description: rpcErrorMessage(err, 'The remove failed.'),
      })
    }
  }

  return (
    <ConfirmDialog
      open={source !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={`Remove ${source?.name ?? 'source'}?`}
      description="Cinema stops checking this add-on for titles. You can add it again later from its manifest link."
      confirmLabel="Remove source"
      confirmVariant="destructive"
      isPending={remove.isPending}
      onConfirm={() => {
        if (source) void removeSource(source)
      }}
    />
  )
}
