import { createFileRoute } from '@tanstack/react-router'
import { TitlePage } from '#/components/title/title-page'

function MoviePage() {
  const { movieId } = Route.useParams()
  return (
    <TitlePage
      request={{
        title: {
          case: 'library',
          value: { target: { case: 'movieId', value: movieId } },
        },
      }}
      notFoundMessage="This movie isn't in the library"
      errorMessage="Couldn't load this movie."
    />
  )
}

export const Route = createFileRoute('/_cinema/_shell/movie/$movieId')({
  component: MoviePage,
})
