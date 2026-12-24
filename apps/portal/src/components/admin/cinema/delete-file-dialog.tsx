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
import { deleteBatches } from '#/components/admin/cinema/delete-batches'
import { matchedTitle } from '#/components/admin/cinema/match-target'
import { rpcErrorMessage } from '#/lib/format'
import { toast } from 'sonner'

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
  const remove = useMutation(CinemaService.method.deleteMediaFiles)
  const [isDeleting, setIsDeleting] = React.useState(false)

  const single = files.length === 1 ? files[0] : undefined
  const label = single ? single.filename : `${files.length} files`

  // One request per batch. The API tries every file and says which failed, so the dialog can
  // retry just those.
  async function deleteFiles() {
    setIsDeleting(true)
    const deleted: string[] = []
    let failureReason: string | undefined
    for (const mediaFileIds of deleteBatches(files.map((file) => file.id))) {
      try {
        const res = await remove.mutateAsync({ mediaFileIds })
        deleted.push(...res.deletedMediaFileIds)
        failureReason ??= res.failures[0]?.message
      } catch (err) {
        failureReason ??= rpcErrorMessage(err, 'The delete failed.')
      }
    }
    setIsDeleting(false)

    // Reloads even when nothing came back as deleted: a request that died part way may still
    // have deleted files on the server.
    void queryClient.invalidateQueries({
      queryKey: createConnectQueryKey({
        schema: CinemaService,
        cardinality: undefined,
      }),
    })
    if (deleted.length > 0) {
      onDeleted(deleted)
    }
    const failedCount = files.length - deleted.length
    if (failedCount === 0) {
      toast.success(`Deleted ${label}.`)
      onClose()
      return
    }
    toast.error(
      single
        ? `Could not delete ${single.filename}.`
        : `Could not delete ${failedCount} of ${files.length} files.`,
      { description: failureReason ?? 'The delete failed.' },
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
