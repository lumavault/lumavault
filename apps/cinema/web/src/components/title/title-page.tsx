import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
  type GetTitleRequestSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  FullScreenError,
  FullScreenSpinner,
} from '@lumavault/ui/components/ui/custom/page-states'
import { useQuery } from '@lumavault/ui/rpc'
import { Navigate } from '@tanstack/react-router'
import { MovieDetails } from '#/components/movie/movie-details'
import { SeriesDetails } from '#/components/series/series-details'
import { MyListButton } from '#/components/title/my-list-button'
import { OutsideTitleDetails } from '#/components/title/outside-title-details'
import { NotInLibrary } from '#/layout/not-in-library'

export type TitlePageRequest = MessageInitShape<typeof GetTitleRequestSchema>

// The kind segment of an outside title's address, or undefined when it names neither.
export function parseTitleKind(kind: string): CatalogKind | undefined {
  if (kind === 'movie') {
    return CatalogKind.MOVIE
  }
  if (kind === 'series') {
    return CatalogKind.SERIES
  }
  return undefined
}

// Reads one title from the title call and renders its page. A title asked for by TMDB ID that
// turns out to be in the library moves to its library address, replacing the outside one.
export function TitlePage({
  request,
  notFoundMessage,
  errorMessage,
}: {
  request: TitlePageRequest
  notFoundMessage: string
  errorMessage: string
}) {
  const query = useQuery(CinemaService.method.getTitle, request)

  if (query.isPending) {
    return <FullScreenSpinner />
  }
  if (query.isError) {
    if (ConnectError.from(query.error).code === Code.NotFound) {
      return <NotInLibrary message={notFoundMessage} />
    }
    return (
      <FullScreenError
        message={errorMessage}
        retryLabel="Try again"
        onRetry={() => void query.refetch()}
      />
    )
  }

  const response = query.data
  const byTmdbId = request.title?.case === 'tmdb'
  const myList = (
    <MyListButton title={{ kind: response.kind, tmdbId: response.tmdbId }} />
  )
  switch (response.title.case) {
    case 'movie':
      return byTmdbId ? (
        <Navigate
          to="/movie/$movieId"
          params={{ movieId: response.title.value.id }}
          replace
        />
      ) : (
        <MovieDetails
          movie={response.title.value}
          state={response.state}
          details={response}
          extraAction={myList}
        />
      )
    case 'series':
      return byTmdbId ? (
        <Navigate
          to="/series/$seriesId"
          params={{ seriesId: response.title.value.id }}
          replace
        />
      ) : (
        // A new key resets the chosen season when moving between series.
        <SeriesDetails
          key={response.title.value.id}
          series={response.title.value}
          state={response.state}
          summaries={response.seasons}
          details={response}
          extraAction={myList}
        />
      )
    case 'outsideTitle':
      return (
        <OutsideTitleDetails
          kind={response.kind}
          tmdbId={response.tmdbId}
          state={response.state}
          title={response.title.value}
          summaries={response.seasons}
          details={response}
          extraAction={myList}
        />
      )
    default:
      return <NotInLibrary message={notFoundMessage} />
  }
}
