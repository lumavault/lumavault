import { useNavigate } from '@tanstack/react-router'
import { RequestControl } from '#/components/sources/request-control'
import {
  episodeTarget,
  useRequestTitle,
  type RequestStatuses,
} from '#/components/sources/use-request-status'

// Play now, Wait for quality, and When ready buttons and status for one episode, with statuses
// loaded once for the whole season.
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
  const { request, watch, isPending } = useRequestTitle()
  const navigate = useNavigate()
  const sourceTarget = episodeTarget(tmdbSeriesId, seasonNumber, episodeNumber)
  const target = {
    case: 'episode' as const,
    value: { tmdbSeriesId, seasonNumber, episodeNumber },
  }

  return (
    <RequestControl
      size="sm"
      status={statuses.statusOf(sourceTarget)}
      progress={statuses.progressOf(sourceTarget)}
      disabled={isPending}
      label={`episode ${episodeNumber}`}
      onRequest={(audio) => request(target, audio)}
      onWatch={(mode, audio) =>
        watch(
          target,
          mode,
          audio,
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
