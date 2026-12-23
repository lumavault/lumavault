import { RequestStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { RequestControl } from '#/components/sources/request-control'
import {
  episodeTarget,
  useRequestTitle,
  type RequestStatuses,
} from '#/components/sources/use-request-status'
import { seasonLabel } from '#/lib/series'

// Requests a whole season, beside its count of episodes Ready once any was requested.
// episodeNumbers are the season's episodes that can be requested; disabled keeps the button
// from asking when none of them can be provided.
export function SeasonRequest({
  tmdbSeriesId,
  seasonNumber,
  episodeNumbers,
  statuses,
  disabled = false,
}: {
  tmdbSeriesId: number
  seasonNumber: number
  episodeNumbers: number[]
  statuses: RequestStatuses
  disabled?: boolean
}) {
  const { request, isPending } = useRequestTitle()
  const episodeStatuses = episodeNumbers.map((episodeNumber) =>
    statuses.statusOf(episodeTarget(tmdbSeriesId, seasonNumber, episodeNumber)),
  )
  const loaded = episodeStatuses.every((status) => status !== undefined)
  const ready = episodeStatuses.filter(
    (status) => status === RequestStatus.READY,
  ).length
  const requestable = episodeStatuses.some(
    (status) =>
      status === RequestStatus.NOT_REQUESTED ||
      status === RequestStatus.UNAVAILABLE ||
      status === RequestStatus.CANCELLED,
  )
  const started = episodeStatuses.some(
    (status) => status !== undefined && status !== RequestStatus.NOT_REQUESTED,
  )

  return (
    <>
      {loaded && requestable ? (
        <RequestControl
          size="sm"
          status={RequestStatus.NOT_REQUESTED}
          disabled={isPending || disabled}
          label={seasonLabel(seasonNumber)}
          onRequest={(audio) =>
            request(
              { case: 'season', value: { tmdbSeriesId, seasonNumber } },
              audio,
            )
          }
        />
      ) : null}
      {started ? (
        <span
          data-testid="season-ready-count"
          className="text-sm font-medium text-foreground/75"
        >
          {ready} of {episodeNumbers.length} Ready
        </span>
      ) : null}
    </>
  )
}
