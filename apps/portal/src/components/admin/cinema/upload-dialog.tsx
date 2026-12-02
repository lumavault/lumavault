import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import { LumaVaultClient } from '@lumavault/sdk'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { cn } from '@lumavault/ui/lib/utils'
import {
  createConnectQueryKey,
  useQueryClient,
  useTransport,
} from '@lumavault/ui/rpc'
import {
  ACCEPT_ATTRIBUTE,
  cinemaUploads,
  phaseLabel,
  progressValue,
  useCinemaUploads,
  type UploadDeps,
  type UploadItem,
  type UploadQueueState,
} from '#/components/admin/cinema/upload-queue'
import { portalConfig } from '#/config'
import { UploadIcon, XIcon } from 'lucide-react'

export interface UploadDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  uploads: UploadQueueState
  onFiles: (files: File[]) => void
  onRemoveQueued: (id: string) => void
  onStopCurrent: () => void
}

export function UploadDialog({
  open,
  onOpenChange,
  uploads,
  onFiles,
  onRemoveQueued,
  onStopCurrent,
}: UploadDialogProps) {
  const [confirmStop, setConfirmStop] = React.useState(false)
  const { current, queued } = uploads

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Upload to the Cinema library</DialogTitle>
            <DialogDescription>
              MP4 and MOV files only. Uploads keep going after you close this
              window.
            </DialogDescription>
          </DialogHeader>

          <DropZone onFiles={onFiles} />

          {current ? (
            <CurrentUpload item={current} onStop={() => setConfirmStop(true)} />
          ) : null}

          {queued.length > 0 ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-medium">Queued</h3>
              <ul className="flex flex-col divide-y rounded-lg border">
                {queued.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center gap-2 px-3 py-2"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {item.file.name}
                    </span>
                    <span className="text-muted-foreground tabular-nums">
                      {formatBytes(BigInt(item.file.size))}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${item.file.name} from the queue`}
                      onClick={() => onRemoveQueued(item.id)}
                    >
                      <XIcon />
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmStop && current !== null}
        onOpenChange={setConfirmStop}
        title="Stop this upload?"
        description={`${current?.file.name ?? 'This file'} stops uploading and is not added to the library.`}
        confirmLabel="Stop upload"
        cancelLabel="Keep uploading"
        confirmVariant="destructive"
        onConfirm={() => {
          setConfirmStop(false)
          onStopCurrent()
        }}
      />
    </>
  )
}

function DropZone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = React.useState(false)

  return (
    <div
      data-testid="cinema-drop-zone"
      className={cn(
        'flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center',
        dragging && 'border-primary bg-muted',
      )}
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        onFiles(Array.from(event.dataTransfer.files))
      }}
    >
      <UploadIcon className="size-5 text-muted-foreground" />
      <p className="text-muted-foreground">Drop .mp4 or .mov files here, or</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => inputRef.current?.click()}
      >
        Choose files
      </Button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTRIBUTE}
        className="sr-only"
        aria-label="Choose video files"
        onChange={(event) => {
          onFiles(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
    </div>
  )
}

function CurrentUpload({
  item,
  onStop,
}: {
  item: UploadItem
  onStop: () => void
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">
          {item.file.name}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Stop uploading ${item.file.name}`}
          disabled={item.phase === 'finishing'}
          onClick={onStop}
        >
          <XIcon />
        </Button>
      </div>
      <Progress
        value={progressValue(item)}
        aria-label={`Upload progress for ${item.file.name}`}
      />
      <span className="text-muted-foreground tabular-nums">
        {phaseLabel(item)}
      </span>
    </div>
  )
}

// Mounted above individual routes so opening the manager from a toast never navigates or scrolls.
export function CinemaUploadDialog() {
  const uploads = useCinemaUploads()
  const transport = useTransport()
  const queryClient = useQueryClient()

  React.useEffect(() => () => cinemaUploads.setManagerOpen(false), [])

  const deps = React.useMemo<UploadDeps>(
    () => ({
      iam: createClient(IamService, transport),
      cinema: createClient(CinemaService, transport),
      storage: new LumaVaultClient({ baseUrl: portalConfig.gatewayUrl }),
      onAdded: () =>
        void queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaService.method.listMediaFiles,
            cardinality: 'finite',
          }),
        }),
    }),
    [transport, queryClient],
  )

  return (
    <UploadDialog
      open={uploads.managerOpen}
      onOpenChange={(open) => cinemaUploads.setManagerOpen(open)}
      uploads={uploads}
      onFiles={(picked) => cinemaUploads.enqueue(picked, deps)}
      onRemoveQueued={(id) => cinemaUploads.remove(id)}
      onStopCurrent={() => cinemaUploads.abortCurrent()}
    />
  )
}
