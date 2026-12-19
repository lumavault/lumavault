import { RequestStatus as Status } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useNavigate } from '@tanstack/react-router'
import { RequestControl } from '#/components/sources/request-control'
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
import { NotAvailableLabel } from '#/components/title/not-available'

const STATUS_TEXT: Record<Requestable, string> = {
  checking: 'Checking if this can be requested…',
  yes: 'Can be requested',
  no: 'Not available to request right now',
  unknown: "Can't be requested yet",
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

// Play now, Wait for quality, and When ready buttons and status for a movie. Ready reloads the
// searches and library pages, so the movie opens as a library title.
export function MovieRequest({
  tmdbId,
  showNotAvailable = false,
}: {
  tmdbId: number
  showNotAvailable?: boolean
}) {
  const requestable = useRequestable('movie', tmdbId)
  const target = movieTarget(tmdbId)
  const statuses = useRequestStatuses([target])
  const status = statuses.statusOf(target)
  const active = status === Status.REQUESTED || status === Status.PREPARING
  const { request, watch, isPending } = useRequestTitle()
  const navigate = useNavigate()
  useRefreshWhenReady(statuses.anyReady)

  return (
    <>
      {showNotAvailable && !active ? (
        <NotAvailableLabel className="basis-full" />
      ) : null}
      <RequestControl
        status={status}
        progress={statuses.progressOf(target)}
        disabled={isPending || requestable !== 'yes'}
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
      {status === Status.NOT_REQUESTED ? (
        <div className="order-last basis-full">
          <RequestStatus requestable={requestable} />
        </div>
      ) : null}
    </>
  )
}
