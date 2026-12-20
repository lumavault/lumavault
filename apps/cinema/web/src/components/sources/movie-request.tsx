import * as React from 'react'
import { TitleState } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { RequestStatus as Status } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { useNavigate } from '@tanstack/react-router'
import { useCancelMyRequest } from '#/components/sources/my-requests'
import { useMyActiveRequestId } from '#/components/sources/relay-preparing'
import { RequestControl } from '#/components/sources/request-control'
import {
  movieTarget,
  useRefreshWhenReady,
  useRequestStatuses,
  useRequestTitle,
  useRetryCheck,
} from '#/components/sources/use-request-status'
import {
  useRequestable,
  type Requestable,
} from '#/components/sources/use-requestable'
import {
  pickActionState,
  type ActionState,
} from '#/components/title/action-state'
import { NotAvailableLabel } from '#/components/title/not-available'
import { RotateCcwIcon } from 'lucide-react'

const STATUS_TEXT: Record<Requestable, string> = {
  checking: 'Checking if this can be requested…',
  yes: 'Can be requested',
  no: 'Not available to request right now',
  unknown: "Couldn't check if this can be requested",
}

function RequestStatus({ requestable }: { requestable: Requestable }) {
  return (
    <p
      role="status"
      data-requestable={requestable}
      className={
        requestable === 'yes'
          ? 'text-sm font-medium text-foreground'
          : 'text-sm font-medium text-muted-foreground'
      }
    >
      {STATUS_TEXT[requestable]}
    </p>
  )
}

// Asks before withdrawing the viewer's own request.
function ConfirmCancel({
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

// A movie's request actions, picked by state: progress and Cancel while the viewer's request is on
// its way, Play now, Wait for quality and When ready (Request again once evicted) while it can be
// requested, a note when no source has it, and disabled buttons with Retry when that could not be
// checked. titleState is the title call's state, shown until the live status and check answer.
// Ready reloads the searches and library pages, so the movie opens as a library title.
export function MovieRequest({
  tmdbId,
  titleState = TitleState.NOT_IN_LIBRARY,
  inLibrary = false,
}: {
  tmdbId: number
  titleState?: TitleState
  inLibrary?: boolean
}) {
  const requestable = useRequestable(
    'movie',
    tmdbId,
    titleState !== TitleState.COULDNT_CHECK,
  )
  const target = movieTarget(tmdbId)
  const statuses = useRequestStatuses([target])
  const liveStatus = statuses.statusOf(target)
  const { request, watch, isPending } = useRequestTitle()
  const navigate = useNavigate()
  const requestId = useMyActiveRequestId(target)
  const [confirming, setConfirming] = React.useState(false)
  const retry = useRetryCheck()
  useRefreshWhenReady(statuses.anyReady)

  const action: ActionState = pickActionState({
    state: titleState,
    inLibrary,
    status: liveStatus,
    requestable,
  })
  if (action === 'notAvailable') {
    return <NotAvailableLabel className="basis-full" />
  }
  // The title call's Requested shows as the first paint, before the live status loads.
  const status =
    action === 'requested' ? (liveStatus ?? Status.REQUESTED) : liveStatus
  const couldntCheck = action === 'couldntCheck'

  return (
    <>
      <RequestControl
        status={status}
        progress={statuses.progressOf(target)}
        disabled={
          isPending || (action !== 'requested' && requestable !== 'yes')
        }
        requestText={action === 'evicted' ? 'Request again' : undefined}
        onCancel={requestId ? () => setConfirming(true) : undefined}
        onRequest={(audio) =>
          request({ case: 'tmdbMovieId', value: tmdbId }, audio)
        }
        onWatch={(mode, audio) =>
          watch(
            { case: 'tmdbMovieId', value: tmdbId },
            mode,
            audio,
            () =>
              void navigate({
                to: '/discover/watch/movie/$tmdbId',
                params: { tmdbId: String(tmdbId) },
              }),
          )
        }
      />
      {couldntCheck ? (
        <Button
          variant="secondary"
          onClick={() => void retry()}
          className="h-11 gap-2 px-5 text-sm font-semibold"
        >
          <RotateCcwIcon aria-hidden className="size-4" />
          Retry
        </Button>
      ) : null}
      {status === Status.NOT_REQUESTED || couldntCheck ? (
        <div className="order-last basis-full">
          <RequestStatus requestable={couldntCheck ? 'unknown' : requestable} />
        </div>
      ) : null}
      <ConfirmCancel
        requestId={requestId}
        open={confirming}
        onOpenChange={setConfirming}
      />
    </>
  )
}
