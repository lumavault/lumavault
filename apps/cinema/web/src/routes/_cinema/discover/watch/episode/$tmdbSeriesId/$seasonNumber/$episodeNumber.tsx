import { createFileRoute } from '@tanstack/react-router'
import { RelayWatch } from '#/components/sources/relay-watch'
import { episodeTarget } from '#/components/sources/use-request-status'

function WatchRequestedEpisodePage() {
  const { tmdbSeriesId, seasonNumber, episodeNumber } = Route.useParams()
  return (
    <RelayWatch
      key={`${tmdbSeriesId}:${seasonNumber}:${episodeNumber}`}
      target={episodeTarget(
        Number(tmdbSeriesId),
        Number(seasonNumber),
        Number(episodeNumber),
      )}
    />
  )
}

// A Play now episode. Outside the shell, so the player takes the whole screen.
export const Route = createFileRoute(
  '/_cinema/discover/watch/episode/$tmdbSeriesId/$seasonNumber/$episodeNumber',
)({
  component: WatchRequestedEpisodePage,
})
