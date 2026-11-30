import { createFileRoute } from '@tanstack/react-router'

function MoviePage() {
  return <h1 className="sr-only">Movie</h1>
}

// Placeholder so links type-check until LUM-134 builds this page.
export const Route = createFileRoute('/_cinema/_shell/movie/$movieId')({
  component: MoviePage,
})
