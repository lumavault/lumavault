import { RequestControl } from '#/components/sources/request-control'
import {
  episodeTarget,
  useRequestTitle,
  type RequestStatuses,
} from '#/components/sources/use-request-status'

// Request button and status for one episode, with statuses loaded once for the whole season.
export function EpisodeRequest({
  tmdbSeriesId,
  seasonNumber,
  episodeNumber,
  statuses,
}: {
  tmdbSeriesId: number
  seasonNumber: number
  episodeNumber: number
  statuses: RequestStatuses
}) {
  const { request, isPending } = useRequestTitle()

  return (
    <RequestControl
      size="sm"
      status={statuses.statusOf(
        episodeTarget(tmdbSeriesId, seasonNumber, episodeNumber),
      )}
      disabled={isPending}
      label={`Request episode ${episodeNumber}`}
      onRequest={() =>
        request({
          case: 'episode',
          value: { tmdbSeriesId, seasonNumber, episodeNumber },
        })
      }
    />
  )
}
