import * as React from 'react'
import { TitleState } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { RequestStatus as Status } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useNavigate } from '@tanstack/react-router'
import { AutoQueuedNote } from '#/components/sources/auto-queued-note'
import { ConfirmCancel } from '#/components/sources/confirm-cancel'
import { useMyActiveRequest } from '#/components/sources/relay-preparing'
import {
  isOnItsWay,
  RequestControl,
} from '#/components/sources/request-control'
import {
  movieTarget,
  useRefreshWhenReady,
  useRequestStatuses,
  useRequestTitle,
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
import { RetryButton } from '#/components/title/title-buttons'

const STATUS_TEXT: Record<Exclude<Requestable, 'no'>, string> = {
  checking: 'Checking if this can be requested…',
  yes: 'Can be requested',
  unknown: "Couldn't check if this can be requested",
}

function RequestStatus({
  requestable,
}: {
  requestable: Exclude<Requestable, 'no'>
}) {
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

// A movie's request actions, picked by state: progress and Cancel while the viewer's request is on
// its way, Play now and Request (Request again once evicted) while it can be
// requested, a note when no source has it, and disabled buttons with Retry when that could not be
// checked. A movie queued for the viewer when they saved it is labeled, with Request and Cancel in
// its menu. titleState is the title call's state, shown until the live status and check answer.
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
  const myRequest = useMyActiveRequest(target)
  const requestId = myRequest?.id
  // Queued when the viewer saved the movie to My List, until they ask for it themselves.
  const autoQueued = myRequest?.autoQueued ?? false
  const [confirming, setConfirming] = React.useState(false)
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
  // The title call's Requested shows as the first paint, before the live status loads. If loading
  // it fails, the buttons stay disabled rather than offering to join a request that may be gone.
  const status =
    action === 'requested' && !statuses.failed
      ? (liveStatus ?? Status.REQUESTED)
      : liveStatus
  const couldntCheck = action === 'couldntCheck'

  return (
    <>
      <RequestControl
        status={status}
        kind="movie"
        audio={statuses.audioOf(target)}
        progress={statuses.progressOf(target)}
        disabled={
          isPending || (action !== 'requested' && requestable !== 'yes')
        }
        requestText={action === 'evicted' ? 'Request again' : undefined}
        autoQueued={autoQueued}
        onCancel={requestId ? () => setConfirming(true) : undefined}
        onRequest={(audioLanguage) =>
          request({ case: 'tmdbMovieId', value: tmdbId }, audioLanguage)
        }
        onWatch={(audioLanguage) =>
          watch(
            { case: 'tmdbMovieId', value: tmdbId },
            audioLanguage,
            () =>
              void navigate({
                to: '/title/watch/movie/$tmdbId',
                params: { tmdbId: String(tmdbId) },
              }),
          )
        }
      />
      {couldntCheck ? <RetryButton /> : null}
      {/* The requests list is not polled here, so the live status decides when the note goes. */}
      {autoQueued && isOnItsWay(status) ? (
        <AutoQueuedNote className="order-last basis-full" />
      ) : null}
      {status === Status.NOT_REQUESTED || couldntCheck ? (
        <div className="order-last basis-full">
          <RequestStatus
            requestable={
              couldntCheck || requestable === 'no' ? 'unknown' : requestable
            }
          />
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
