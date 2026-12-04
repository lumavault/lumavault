import * as React from 'react'
import { equals } from '@bufbuild/protobuf'
import {
  CinemaSourcesService,
  RequestMode,
  SourceTargetSchema,
  ViewerStep,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { useQuery } from '@lumavault/ui/rpc'
import {
  PlayerBackButton,
  useLeavePlayer,
} from '#/components/player/player-message'
import {
  isActiveStep,
  stepLabel,
  useCancelMyRequest,
} from '#/components/sources/my-requests'
import { MODE_TEXT } from '#/components/sources/request-progress'

// The viewer's own active request for this title, which Cancel withdraws. Undefined when
// someone else asked for it, so there is nothing of theirs to take back.
export function useMyActiveRequestId(target: SourceTarget): string | undefined {
  const requests = useQuery(CinemaSourcesService.method.listMyRequests, {})
  return requests.data?.requests.find(
    (request) =>
      request.target &&
      equals(SourceTargetSchema, request.target, target) &&
      isActiveStep(request.step),
  )?.id
}

// Withdraws the viewer's request after they confirm, then leaves the player.
function CancelRequestButton({ requestId }: { requestId: string }) {
  const [open, setOpen] = React.useState(false)
  const leave = useLeavePlayer()
  const { cancel, pendingId } = useCancelMyRequest(
    "Couldn't cancel this request.",
  )
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="text-white/80 hover:bg-white/10 hover:text-white"
        onClick={() => setOpen(true)}
      >
        Cancel
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Cancel this request?"
        description="You can request it again from Discover."
        confirmLabel="Cancel request"
        cancelLabel="Keep waiting"
        confirmVariant="destructive"
        isPending={pendingId === requestId}
        onConfirm={() =>
          cancel(requestId, {
            onSuccess: () => {
              setOpen(false)
              leave()
            },
          })
        }
      />
    </>
  )
}

interface PreparingScreenProps {
  step: ViewerStep
  percent?: number
  // The mode of the job being prepared, so a viewer who joined it sees what is running.
  mode?: RequestMode
  requestId?: string
}

// Shown while a Play now or Wait for quality title is on its way, with the step it is at.
export function PreparingScreen({
  step,
  percent,
  mode,
  requestId,
}: PreparingScreenProps) {
  const downloading = step === ViewerStep.DOWNLOADING && percent !== undefined
  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center gap-4 bg-black">
      <PlayerBackButton className="absolute top-4 left-4" />
      <Spinner aria-hidden className="size-10 text-white" />
      <p role="status" className="text-base text-white/90">
        {/* Play now says Preparing where the Requests page says Requested. */}
        {step === ViewerStep.UNSPECIFIED
          ? 'Preparing'
          : stepLabel(step, percent)}
      </p>
      {mode ? (
        <p data-testid="relay-mode" className="text-sm text-white/70">
          {MODE_TEXT[mode]}
        </p>
      ) : null}
      {downloading ? (
        <Progress
          value={percent}
          aria-label="Downloaded"
          className="w-56 [&_[data-slot=progress-indicator]]:bg-white [&_[data-slot=progress-track]]:bg-white/20"
        />
      ) : null}
      {requestId ? <CancelRequestButton requestId={requestId} /> : null}
    </main>
  )
}
