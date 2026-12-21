import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { useCancelMyRequest } from '#/components/sources/my-requests'

// Asks before withdrawing the viewer's own request.
export function ConfirmCancel({
  requestId,
  open,
  onOpenChange,
}: {
  requestId: string | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { cancel, pendingId } = useCancelMyRequest(
    "Couldn't cancel this request.",
  )
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Cancel this request?"
      description="You can request it again later."
      confirmLabel="Cancel request"
      cancelLabel="Keep waiting"
      confirmVariant="destructive"
      isPending={requestId !== undefined && pendingId === requestId}
      onConfirm={() => {
        if (requestId) {
          cancel(requestId, { onSuccess: () => onOpenChange(false) })
        }
      }}
    />
  )
}
