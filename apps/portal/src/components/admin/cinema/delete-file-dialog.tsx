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

interface DeleteFileDialogProps {
  file: MediaFile | null
  onClose: () => void
}

export function DeleteFileDialog({ file, onClose }: DeleteFileDialogProps) {
  const queryClient = useQueryClient()
  const remove = useMutation(CinemaService.method.deleteMediaFile, {
    onSuccess: (_response, request) => {
      void queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaService,
          cardinality: undefined,
        }),
      })
      toast.success(`Deleted ${file?.filename ?? request.mediaFileId}.`)
      onClose()
    },
    onError: (err) => {
      toast.error(`Could not delete ${file?.filename ?? 'the file'}.`, {
        description: rpcErrorMessage(err, 'The delete failed.'),
      })
    },
  })

  const title = file ? matchedTitle(file) : null

  return (
    <ConfirmDialog
      open={file !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={`Delete ${file?.filename ?? 'file'}?`}
      description={
        title
          ? `This frees its storage, and ${title} leaves Cinema. Watch progress is kept.`
          : 'This removes the file from the library and frees its storage.'
      }
      confirmLabel="Delete file"
      confirmVariant="destructive"
      isPending={remove.isPending}
      onConfirm={() => {
        if (file) remove.mutate({ mediaFileId: file.id })
      }}
    />
  )
}
