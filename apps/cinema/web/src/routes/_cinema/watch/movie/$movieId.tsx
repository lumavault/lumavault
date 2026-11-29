import { createFileRoute } from '@tanstack/react-router'

function WatchMoviePage() {
  return (
    <main className="min-h-svh bg-black">
      <h1 className="sr-only">Player</h1>
    </main>
  )
}

export const Route = createFileRoute('/_cinema/watch/movie/$movieId')({
  component: WatchMoviePage,
})
