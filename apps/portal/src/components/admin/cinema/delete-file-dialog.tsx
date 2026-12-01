import * as React from 'react'
import {
  CinemaService,
  type MediaFile,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import {
  createConnectQueryKey,
  useMutation,
  useQueryClient,
} from '@lumavault/ui/rpc'
import { targetLabel } from '#/components/admin/cinema/match-target'
import { rpcErrorMessage } from '#/lib/format'
import { toast } from 'sonner'

function matchedTitle(file: MediaFile): string | null {
  switch (file.match.case) {
    case 'movie':
      return targetLabel({ case: 'movie', ...file.match.value })
    case 'episode':
      return targetLabel({ case: 'episode', ...file.match.value })
    default:
      return null
  }
}

function describeDelete(files: MediaFile[]): string {
  if (files.length > 1) {
    return 'This removes them from the library and frees their storage. Matched titles leave Cinema. Watch progress is kept.'
  }
  const title = files[0] ? matchedTitle(files[0]) : null
  return title
    ? `This frees its storage, and ${title} leaves Cinema. Watch progress is kept.`
    : 'This removes the file from the library and frees its storage.'
}

interface DeleteFileDialogProps {
  /** Files to delete. The dialog is open while this is non-empty. */
  files: MediaFile[]
  /** Called with the IDs that were deleted, including after a partial failure. */
  onDeleted: (ids: string[]) => void
  onClose: () => void
}

export function DeleteFileDialog({
  files,
  onDeleted,
  onClose,
}: DeleteFileDialogProps) {
  const queryClient = useQueryClient()
  const remove = useMutation(CinemaService.method.deleteMediaFile)
  const [isDeleting, setIsDeleting] = React.useState(false)

  const single = files.length === 1 ? files[0] : undefined
  const label = single ? single.filename : `${files.length} files`

  // One at a time, so a failure leaves the rest untouched and the dialog can retry just those.
  async function deleteFiles() {
    setIsDeleting(true)
    const deleted: string[] = []
    let failure: unknown
    for (const file of files) {
      try {
        await remove.mutateAsync({ mediaFileId: file.id })
        deleted.push(file.id)
      } catch (err) {
        failure ??= err
      }
    }
    setIsDeleting(false)

    if (deleted.length > 0) {
      void queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaService,
          cardinality: undefined,
        }),
      })
      onDeleted(deleted)
    }
    if (failure === undefined) {
      toast.success(`Deleted ${label}.`)
      onClose()
      return
    }
    const failedCount = files.length - deleted.length
    toast.error(
      single
        ? `Could not delete ${single.filename}.`
        : `Could not delete ${failedCount} of ${files.length} files.`,
      { description: rpcErrorMessage(failure, 'The delete failed.') },
    )
  }

  return (
    <ConfirmDialog
      open={files.length > 0}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={`Delete ${label}?`}
      description={describeDelete(files)}
      confirmLabel={single ? 'Delete file' : `Delete ${files.length} files`}
      confirmVariant="destructive"
      isPending={isDeleting}
      onConfirm={() => void deleteFiles()}
    />
  )
}
