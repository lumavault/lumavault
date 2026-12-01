import { createFileRoute } from '@tanstack/react-router'

function WatchEpisodePage() {
  return (
    <main className="min-h-svh bg-black">
      <h1 className="sr-only">Player</h1>
    </main>
  )
}

// Placeholder so links type-check until LUM-136 builds the player.
export const Route = createFileRoute('/_cinema/watch/episode/$episodeId')({
  component: WatchEpisodePage,
})
