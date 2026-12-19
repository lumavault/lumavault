import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  FullScreenError,
  FullScreenSpinner,
} from '@lumavault/ui/components/ui/custom/page-states'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { MovieDetails } from '#/components/movie/movie-details'
import { MyListButton } from '#/components/title/my-list-button'
import { NotInLibrary } from '#/layout/not-in-library'

function MoviePage() {
  const { movieId } = Route.useParams()
  const movieQuery = useQuery(CinemaService.method.getMovie, { movieId })

  if (movieQuery.isPending) {
    return <FullScreenSpinner />
  }
  if (movieQuery.isError) {
    if (ConnectError.from(movieQuery.error).code === Code.NotFound) {
      return <NotInLibrary message="This movie isn't in the library" />
    }
    return (
      <FullScreenError
        message="Couldn't load this movie."
        retryLabel="Try again"
        onRetry={() => void movieQuery.refetch()}
      />
    )
  }
  const movie = movieQuery.data.movie
  if (!movie) {
    return <NotInLibrary message="This movie isn't in the library" />
  }
  return (
    <MovieDetails
      movie={movie}
      details={movieQuery.data}
      extraAction={
        <MyListButton
          title={{ kind: CatalogKind.MOVIE, tmdbId: movie.tmdbId }}
        />
      }
    />
  )
}

export const Route = createFileRoute('/_cinema/_shell/movie/$movieId')({
  component: MoviePage,
})
