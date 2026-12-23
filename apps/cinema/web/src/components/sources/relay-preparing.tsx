import * as React from 'react'
import { equals } from '@bufbuild/protobuf'
import {
  CinemaSourcesService,
  RequestMode,
  SourceTargetSchema,
  ViewerStep,
  type MyRequest,
  type SourceTarget,
  type TitleLiveStats,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { cn } from '@lumavault/ui/lib/utils'
import { useQuery } from '@lumavault/ui/rpc'
import {
  PlayerBackButton,
  useLeavePlayer,
} from '#/components/player/player-message'
import { DownloadStats } from '#/components/sources/download-stats'
import {
  isActiveStep,
  loadingSteps,
  overallProgress,
  stepLabel,
  useCancelMyRequest,
} from '#/components/sources/my-requests'
import { MODE_TEXT } from '#/components/sources/request-progress'
import { CheckIcon, CircleIcon, LoaderCircleIcon } from 'lucide-react'

// The viewer's own active request for this title. Undefined when someone else asked for it, so
// there is nothing of theirs to take back, or while disabled.
export function useMyActiveRequest(
  target: SourceTarget,
  enabled = true,
): MyRequest | undefined {
  const requests = useQuery(
    CinemaSourcesService.method.listMyRequests,
    {},
    { enabled },
  )
  return requests.data?.requests.find(
    (request) =>
      request.target &&
      equals(SourceTargetSchema, request.target, target) &&
      isActiveStep(request.step),
  )
}

// The ID of the viewer's own active request for this title, which Cancel withdraws.
export function useMyActiveRequestId(
  target: SourceTarget,
  enabled = true,
): string | undefined {
  return useMyActiveRequest(target, enabled)?.id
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
        description="You can request it again from its title page."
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
  // From the live stats stream: place in line while queued, speed while downloading.
  placeInLine?: number
  live?: TitleLiveStats
}

// Shown while a Play now title is on its way, with overall progress and steps.
export function PreparingScreen({
  step,
  percent,
  mode,
  requestId,
  placeInLine,
  live,
}: PreparingScreenProps) {
  const downloading = step === ViewerStep.DOWNLOADING && percent !== undefined
  const steps = loadingSteps(step)
  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center gap-5 bg-black px-6">
      <PlayerBackButton className="absolute top-4 left-4" />
      <Spinner aria-hidden className="size-10 text-white" />
      <div className="flex w-full max-w-xs flex-col items-center gap-2">
        <p role="status" className="text-base font-medium text-white/95">
          {/* Play now says Preparing where the Requests page says Requested. */}
          {step === ViewerStep.UNSPECIFIED ? 'Preparing' : stepLabel(step)}
        </p>
        {mode ? (
          <p data-testid="relay-mode" className="text-sm text-white/65">
            {MODE_TEXT[mode]}
          </p>
        ) : null}
        <Progress
          value={overallProgress(step, percent)}
          aria-label="Overall progress"
          className="mt-1 w-full [&_[data-slot=progress-indicator]]:bg-white [&_[data-slot=progress-track]]:bg-white/20"
        />
        <DownloadStats
          placeInLine={placeInLine}
          live={live}
          className="justify-center text-sm text-white/75"
          buttonClassName="text-white/90"
        />
      </div>
      <ol
        aria-label="Loading steps"
        className="flex w-full max-w-xs flex-col gap-2.5 text-sm"
      >
        {steps.map((item) => (
          <li
            key={item.id}
            data-step-id={item.id}
            data-step-state={item.state}
            aria-current={item.state === 'current' ? 'step' : undefined}
            className="flex flex-col gap-1.5"
          >
            <div className="flex items-center gap-2.5">
              {item.state === 'done' ? (
                <CheckIcon
                  aria-hidden
                  className="size-4 shrink-0 text-white/75"
                />
              ) : item.state === 'current' ? (
                <LoaderCircleIcon
                  aria-hidden
                  className="size-4 shrink-0 animate-spin text-white motion-reduce:animate-none"
                />
              ) : (
                <CircleIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-white/30"
                />
              )}
              <span
                className={cn(
                  item.state === 'current' && 'font-medium text-white',
                  item.state === 'done' && 'text-white/65',
                  item.state === 'upcoming' && 'text-white/35',
                )}
              >
                {item.label}
              </span>
            </div>
            {item.id === 'downloading' && downloading ? (
              <Progress
                value={percent}
                aria-label="Downloaded"
                className="ml-6.5 w-[calc(100%-1.625rem)] [&_[data-slot=progress-indicator]]:bg-white/85 [&_[data-slot=progress-track]]:bg-white/15"
              />
            ) : null}
          </li>
        ))}
      </ol>
      {requestId ? <CancelRequestButton requestId={requestId} /> : null}
    </main>
  )
}
