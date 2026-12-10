import {
  GarbageCollectionRefusal,
  type PreviewGarbageCollectionResponse,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@lumavault/ui/components/ui/alert-dialog'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { refusalAdvice } from '#/components/admin/workers/gc-sweep-summary'
import { rpcErrorMessage } from '#/lib/format'

interface ApproveSweepDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  preview: PreviewGarbageCollectionResponse | undefined
  isPreviewPending: boolean
  previewError: unknown
  onApprove: () => void
  onRun: () => void
}

interface SweepDialogText {
  title: string
  description: string
  action?: { label: string; destructive: boolean; onClick: () => void }
}

function sweepDialogText(props: ApproveSweepDialogProps): SweepDialogText {
  const { preview } = props
  if (props.previewError) {
    return {
      title: 'Could not check the sweep',
      description: rpcErrorMessage(
        props.previewError,
        'Could not preview the sweep.',
      ),
    }
  }
  if (props.isPreviewPending || !preview) {
    return {
      title: 'Approve one large sweep?',
      description: 'Checking what the sweep would delete...',
    }
  }
  const counts = `${preview.deleteChunks.toString()} of ${preview.totalChunks.toString()} chunks (${formatBytes(preview.deleteBytes)})`
  switch (preview.refusal) {
    case GarbageCollectionRefusal.TOO_LARGE:
      return {
        title: 'Approve one large sweep?',
        description: `This sweep deletes ${counts} that no object uses any more. This cannot be undone. Only this one sweep skips the size check; hourly sweeps keep it.`,
        action: {
          label: 'Approve and sweep',
          destructive: true,
          onClick: props.onApprove,
        },
      }
    case GarbageCollectionRefusal.UNSPECIFIED:
      return {
        title: 'The sweep is no longer too large',
        description: `A sweep now deletes ${counts} and passes the size check, so it needs no approval.`,
        action: { label: 'Run now', destructive: false, onClick: props.onRun },
      }
    default:
      return {
        title: 'This sweep cannot be approved',
        description: refusalAdvice(preview.refusal, preview.deleteChunks),
      }
  }
}

export function ApproveSweepDialog(props: ApproveSweepDialogProps) {
  const content = sweepDialogText(props)
  const checking = props.isPreviewPending && !props.previewError

  return (
    <AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{content.title}</AlertDialogTitle>
          <AlertDialogDescription>{content.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            {content.action ? 'Cancel' : 'Close'}
          </AlertDialogCancel>
          {checking ? (
            <AlertDialogAction variant="destructive" disabled aria-busy>
              <Spinner data-icon="inline-start" aria-hidden="true" />
              Approve and sweep
            </AlertDialogAction>
          ) : content.action ? (
            <AlertDialogAction
              variant={content.action.destructive ? 'destructive' : 'default'}
              onClick={content.action.onClick}
            >
              {content.action.label}
            </AlertDialogAction>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
