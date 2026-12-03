import { createFileRoute } from '@tanstack/react-router'
import { RelayWatch } from '#/components/sources/relay-watch'
import { movieTarget } from '#/components/sources/use-request-status'

function WatchRequestedMoviePage() {
  const { tmdbId } = Route.useParams()
  return <RelayWatch key={tmdbId} target={movieTarget(Number(tmdbId))} />
}

// A Play now movie. Outside the shell, so the player takes the whole screen.
export const Route = createFileRoute('/_cinema/discover/watch/movie/$tmdbId')({
  component: WatchRequestedMoviePage,
})
