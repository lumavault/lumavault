import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import {
  CinemaService,
  type MediaFile,
  type SubtitleTrack,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { App, IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { Checkbox } from '@lumavault/ui/components/ui/checkbox'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { Input } from '@lumavault/ui/components/ui/input'
import { Separator } from '@lumavault/ui/components/ui/separator'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useAppForm } from '@lumavault/ui/form'
import {
  createConnectQueryKey,
  useMutation,
  useQuery,
  useQueryClient,
  useTransport,
} from '@lumavault/ui/rpc'
import { deleteBatches } from '#/components/admin/cinema/delete-batches'
import {
  formatSubtitleLanguage,
  inferSubtitleMetadata,
  prepareSubtitleUpload,
  SUBTITLE_ACCEPT_ATTRIBUTE,
} from '#/components/admin/cinema/subtitle-file'
import { portalConfig } from '#/config'
import { rpcErrorMessage } from '#/lib/format'
import { LanguagesIcon, SubtitlesIcon, TagIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'

const SUBTITLE_MIME_TYPE = 'text/vtt'

const subtitleFormSchema = z.object({
  language: z.string().trim().max(32, 'Language code is too long.'),
  label: z.string().trim().max(200, 'Label must be at most 200 characters.'),
  isDefault: z.boolean(),
  isForced: z.boolean(),
})

function trackTitle(track: SubtitleTrack): string {
  if (track.label.trim()) {
    return track.label
  }
  const display = formatSubtitleLanguage(track.language)
  return display || track.language || 'Unknown language'
}

interface SubtitlesDialogProps {
  file: MediaFile
  onClose: () => void
}

// Mount with a key per file so each opening starts with a fresh upload form.
export function SubtitlesDialog({ file, onClose }: SubtitlesDialogProps) {
  const transport = useTransport()
  const queryClient = useQueryClient()
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const [pickedFile, setPickedFile] = React.useState<File | null>(null)
  const [fileError, setFileError] = React.useState<string | null>(null)
  const [uploadError, setUploadError] = React.useState<string | null>(null)
  const [isUploading, setIsUploading] = React.useState(false)
  const [isDeleting, setIsDeleting] = React.useState(false)
  const [deleteTargets, setDeleteTargets] = React.useState<SubtitleTrack[]>([])
  const [selectedIds, setSelectedIds] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  )

  const clients = React.useMemo(
    () => ({
      iam: createClient(IamService, transport),
      cinema: createClient(CinemaService, transport),
      storage: new LumaVaultClient({ baseUrl: portalConfig.gatewayUrl }),
    }),
    [transport],
  )

  const tracksQuery = useQuery(CinemaService.method.listSubtitleTracks, {
    mediaFileId: file.id,
  })

  const invalidateTracks = React.useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaService.method.listSubtitleTracks,
          input: { mediaFileId: file.id },
          cardinality: 'finite',
        }),
      }),
    [queryClient, file.id],
  )

  const removeTracks = useMutation(CinemaService.method.deleteSubtitleTracks)

  async function confirmDeleteTracks() {
    if (deleteTargets.length === 0) return
    setIsDeleting(true)
    const deleted: string[] = []
    let failure: unknown
    // One request per batch, and a batch deletes all of its tracks or none.
    const batches = deleteBatches(deleteTargets.map((track) => track.id))
    for (const subtitleTrackIds of batches) {
      try {
        await removeTracks.mutateAsync({ subtitleTrackIds })
        deleted.push(...subtitleTrackIds)
      } catch (err) {
        failure ??= err
      }
    }
    setIsDeleting(false)

    if (deleted.length > 0) {
      void invalidateTracks()
      setDeleteTargets((current) =>
        current.filter((track) => !deleted.includes(track.id)),
      )
      setSelectedIds((current) => {
        const next = new Set(current)
        for (const id of deleted) {
          next.delete(id)
        }
        return next
      })
    }
    if (failure === undefined) {
      toast.success(
        deleteTargets.length === 1
          ? 'Deleted subtitle track.'
          : `Deleted ${deleteTargets.length} subtitle tracks.`,
      )
      setDeleteTargets([])
      return
    }
    const failedCount = deleteTargets.length - deleted.length
    toast.error(
      deleteTargets.length === 1
        ? 'Could not delete subtitle track.'
        : `Could not delete ${failedCount} of ${deleteTargets.length} subtitle tracks.`,
      { description: rpcErrorMessage(failure, 'The delete failed.') },
    )
  }

  const form = useAppForm({
    defaultValues: {
      language: '',
      label: '',
      isDefault: false,
      isForced: false,
    },
    validators: { onSubmit: subtitleFormSchema },
    onSubmit: async ({ value }) => {
      if (!pickedFile) {
        setFileError('Choose a .vtt or .srt file to upload.')
        return
      }
      setFileError(null)
      setUploadError(null)
      setIsUploading(true)
      let reservationId = ''
      try {
        const preparedFile = await prepareSubtitleUpload(pickedFile)
        const preparedUpload = await clients.storage.prepareUpload(
          preparedFile.bytes,
        )
        const reservation = await clients.iam.prepareUpload({
          app: App.CINEMA,
          sizeBytes: BigInt(preparedFile.bytes.byteLength),
          sharedLibrary: true,
          manifestHash: preparedUpload.manifestHash,
        })
        reservationId = reservation.reservationId
        const object = await clients.storage.upload(preparedUpload, {
          namespace: Namespace.CINEMA,
          ticket: reservation.uploadTicket,
          filename: preparedFile.filename,
          mimeType: SUBTITLE_MIME_TYPE,
        })
        await clients.cinema.addSubtitleTrack({
          mediaFileId: file.id,
          reservationId,
          objectId: object.id,
          language: value.language.trim(),
          label: value.label.trim(),
          isDefault: value.isDefault,
          isForced: value.isForced,
        })
        reservationId = ''
        await invalidateTracks()
        form.reset()
        setPickedFile(null)
        if (fileInputRef.current) {
          fileInputRef.current.value = ''
        }
        toast.success(`Added subtitle ${preparedFile.filename}.`)
      } catch (err) {
        if (reservationId) {
          void clients.iam
            .cancelUpload({ reservationId })
            .catch(() => undefined)
        }
        setUploadError(
          rpcErrorMessage(
            err,
            err instanceof Error ? err.message : 'Could not upload subtitle.',
          ),
        )
      } finally {
        setIsUploading(false)
      }
    },
  })

  function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const next = event.target.files?.[0] ?? null
    setPickedFile(next)
    setFileError(null)
    setUploadError(null)
    if (!next) {
      return
    }
    const inferred = inferSubtitleMetadata(next.name)
    form.setFieldValue('language', inferred.language)
    form.setFieldValue('label', inferred.label)
    form.setFieldValue('isDefault', inferred.isDefault)
    form.setFieldValue('isForced', inferred.isForced)
  }

  function handleOpenChange(open: boolean) {
    if (!open && !isUploading && !isDeleting) {
      onClose()
    }
  }

  const tracks = tracksQuery.data?.tracks ?? []
  const selectedTracks = tracks.filter((track) => selectedIds.has(track.id))
  const allSelected =
    tracks.length > 0 && selectedTracks.length === tracks.length
  const someSelected = selectedTracks.length > 0 && !allSelected
  const singleDeleteTarget =
    deleteTargets.length === 1 ? deleteTargets[0] : undefined

  function toggleTrackSelected(trackId: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(trackId)
      } else {
        next.delete(trackId)
      }
      return next
    })
  }

  function toggleAllSelected(checked: boolean) {
    setSelectedIds(
      checked ? new Set(tracks.map((track) => track.id)) : new Set(),
    )
  }

  return (
    <>
      <Dialog open onOpenChange={handleOpenChange}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Subtitles for {file.filename}</DialogTitle>
            <DialogDescription>
              Upload .vtt or .srt tracks for this file. SRT files are converted
              to WebVTT before upload.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4">
            {tracksQuery.isPending ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : tracksQuery.error ? (
              <StatusAlert
                variant="destructive"
                description={rpcErrorMessage(
                  tracksQuery.error,
                  'Could not load subtitle tracks.',
                )}
              />
            ) : tracks.length === 0 ? (
              <EmptyState
                icon={<SubtitlesIcon />}
                title="No subtitle tracks yet."
              />
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Checkbox
                      aria-label="Select all subtitles"
                      checked={allSelected}
                      indeterminate={someSelected}
                      disabled={isUploading || isDeleting}
                      onCheckedChange={(checked) =>
                        toggleAllSelected(Boolean(checked))
                      }
                    />
                    <span>
                      {selectedTracks.length > 0
                        ? `${selectedTracks.length} selected`
                        : `Select all (${tracks.length})`}
                    </span>
                  </label>
                  {selectedTracks.length > 0 ? (
                    <Button
                      type="button"
                      variant="destructive"
                      size="xs"
                      disabled={isUploading || isDeleting}
                      onClick={() => setDeleteTargets(selectedTracks)}
                    >
                      <Trash2Icon data-icon="inline-start" />
                      Delete selected ({selectedTracks.length})
                    </Button>
                  ) : null}
                </div>
                <ul className="max-h-60 divide-y overflow-y-auto rounded-md border">
                  {tracks.map((track) => (
                    <li
                      key={track.id}
                      className="flex items-center justify-between gap-3 px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <Checkbox
                          aria-label={`Select ${trackTitle(track)}`}
                          checked={selectedIds.has(track.id)}
                          disabled={isUploading || isDeleting}
                          onCheckedChange={(checked) =>
                            toggleTrackSelected(track.id, Boolean(checked))
                          }
                        />
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <TruncatedText className="font-medium">
                            {trackTitle(track)}
                          </TruncatedText>
                          {track.language ? (
                            <Badge variant="outline">{track.language}</Badge>
                          ) : null}
                          {track.isDefault ? (
                            <Badge variant="secondary">Default</Badge>
                          ) : null}
                          {track.isForced ? (
                            <Badge variant="secondary">Forced</Badge>
                          ) : null}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete ${trackTitle(track)}`}
                        disabled={isUploading || isDeleting}
                        onClick={() => setDeleteTargets([track])}
                      >
                        <Trash2Icon />
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <Separator />

            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                void form.handleSubmit()
              }}
            >
              <FormField
                id={`subtitle-file-${file.id}`}
                label="Subtitle file"
                description="Accepts .vtt or .srt."
                invalid={fileError !== null}
                errors={fileError ? [{ message: fileError }] : undefined}
                disabled={isUploading}
              >
                <Input
                  ref={fileInputRef}
                  id={`subtitle-file-${file.id}`}
                  type="file"
                  accept={SUBTITLE_ACCEPT_ATTRIBUTE}
                  disabled={isUploading}
                  onChange={handleFileChange}
                />
              </FormField>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <form.AppField name="language">
                  {(field) => (
                    <field.TextField
                      label="Language"
                      placeholder="en, es, pt-BR"
                      icon={LanguagesIcon}
                      disabled={isUploading}
                    />
                  )}
                </form.AppField>

                <form.AppField name="label">
                  {(field) => (
                    <field.TextField
                      label="Label"
                      placeholder="English (SDH)"
                      icon={TagIcon}
                      disabled={isUploading}
                    />
                  )}
                </form.AppField>
              </div>

              <div className="flex flex-wrap gap-4">
                <form.AppField name="isDefault">
                  {(field) => (
                    <field.CheckboxField
                      label="Default track"
                      disabled={isUploading}
                    />
                  )}
                </form.AppField>

                <form.AppField name="isForced">
                  {(field) => (
                    <field.CheckboxField
                      label="Forced (foreign dialogue)"
                      disabled={isUploading}
                    />
                  )}
                </form.AppField>
              </div>

              {uploadError ? (
                <StatusAlert variant="destructive" description={uploadError} />
              ) : null}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isUploading}
                  onClick={onClose}
                >
                  Close
                </Button>
                <form.AppForm>
                  <form.SubmitButton
                    loading={isUploading}
                    disabled={!pickedFile}
                  >
                    Upload subtitle
                  </form.SubmitButton>
                </form.AppForm>
              </DialogFooter>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTargets.length > 0}
        onOpenChange={(open) => {
          if (!open && !isDeleting) {
            setDeleteTargets([])
          }
        }}
        title={
          singleDeleteTarget
            ? `Delete ${trackTitle(singleDeleteTarget)}?`
            : `Delete ${deleteTargets.length} subtitle tracks?`
        }
        description={
          singleDeleteTarget
            ? 'This removes the subtitle track and frees its stored file.'
            : 'This removes the selected subtitle tracks and frees their stored files.'
        }
        confirmLabel={
          singleDeleteTarget
            ? 'Delete subtitle'
            : `Delete ${deleteTargets.length} subtitles`
        }
        confirmVariant="destructive"
        isPending={isDeleting}
        onConfirm={() => void confirmDeleteTracks()}
      />
    </>
  )
}
