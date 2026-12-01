import { createFileRoute } from '@tanstack/react-router'
import { WatchPlayer } from '#/components/player/watch-player'

function WatchEpisodePage() {
  const { episodeId } = Route.useParams()
  return (
    <WatchPlayer
      key={episodeId}
      target={{ case: 'episodeId', value: episodeId }}
    />
  )
}

// Outside the shell, so the player takes the whole screen with no top bar.
export const Route = createFileRoute('/_cinema/watch/episode/$episodeId')({
  component: WatchEpisodePage,
})
