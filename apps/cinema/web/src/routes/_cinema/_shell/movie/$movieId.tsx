import { createFileRoute } from '@tanstack/react-router'

function MoviePage() {
  return <h1 className="sr-only">Movie</h1>
}

export const Route = createFileRoute('/_cinema/_shell/movie/$movieId')({
  component: MoviePage,
})
