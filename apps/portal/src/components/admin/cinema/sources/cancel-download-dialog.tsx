import {
  CinemaSourcesService,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { useMutation } from '@lumavault/ui/rpc'
import { rpcErrorMessage } from '#/lib/format'
import { toast } from 'sonner'

interface CancelDownloadDialogProps {
  /** Job to cancel. The dialog is open while this is set. */
  job: DownloadJob | null
  onCancelled: () => void
  onClose: () => void
}

export function CancelDownloadDialog({
  job,
  onCancelled,
  onClose,
}: CancelDownloadDialogProps) {
  const cancel = useMutation(CinemaSourcesService.method.cancelDownloadJob)

  async function cancelJob(target: DownloadJob) {
    try {
      await cancel.mutateAsync({ jobId: target.id })
      toast.success(`Cancelled ${target.displayTitle}.`)
      onCancelled()
      onClose()
    } catch (err) {
      toast.error(`Could not cancel ${target.displayTitle}.`, {
        description: rpcErrorMessage(err, 'The cancel failed.'),
      })
    }
  }

  return (
    <ConfirmDialog
      open={job !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={`Cancel ${job?.displayTitle ?? 'download'}?`}
      description="The downloader stops and deletes what it has so far. Viewers see the title as unavailable and can request it again."
      confirmLabel="Cancel download"
      confirmVariant="destructive"
      isPending={cancel.isPending}
      onConfirm={() => {
        if (job) void cancelJob(job)
      }}
    />
  )
}
