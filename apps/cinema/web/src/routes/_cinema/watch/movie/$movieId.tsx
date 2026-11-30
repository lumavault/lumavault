import { createFileRoute } from '@tanstack/react-router'
import { WatchPlayer } from '#/components/player/watch-player'

function WatchMoviePage() {
  const { movieId } = Route.useParams()
  return (
    <WatchPlayer key={movieId} target={{ case: 'movieId', value: movieId }} />
  )
}

// Outside the shell, so the player takes the whole screen with no top bar.
export const Route = createFileRoute('/_cinema/watch/movie/$movieId')({
  component: WatchMoviePage,
})
