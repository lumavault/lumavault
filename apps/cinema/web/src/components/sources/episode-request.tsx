import { useNavigate } from '@tanstack/react-router'
import { RequestControl } from '#/components/sources/request-control'
import {
  episodeTarget,
  useRequestTitle,
  type RequestStatuses,
} from '#/components/sources/use-request-status'

// Play now and When ready buttons and status for one episode, with statuses loaded once for the
// whole season.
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
  const { request, playNow, isPending } = useRequestTitle()
  const navigate = useNavigate()
  const target = {
    case: 'episode' as const,
    value: { tmdbSeriesId, seasonNumber, episodeNumber },
  }

  return (
    <RequestControl
      size="sm"
      status={statuses.statusOf(
        episodeTarget(tmdbSeriesId, seasonNumber, episodeNumber),
      )}
      disabled={isPending}
      label={`episode ${episodeNumber}`}
      onRequest={() => request(target)}
      onPlayNow={() =>
        playNow(
          target,
          () =>
            void navigate({
              to: '/discover/watch/episode/$tmdbSeriesId/$seasonNumber/$episodeNumber',
              params: {
                tmdbSeriesId: String(tmdbSeriesId),
                seasonNumber: String(seasonNumber),
                episodeNumber: String(episodeNumber),
              },
            }),
        )
      }
    />
  )
}
