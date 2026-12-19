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
import { SeriesDetails } from '#/components/series/series-details'
import { MyListButton } from '#/components/title/my-list-button'
import { NotInLibrary } from '#/layout/not-in-library'

function SeriesPage() {
  const { seriesId } = Route.useParams()
  const seriesQuery = useQuery(CinemaService.method.getSeries, { seriesId })

  if (seriesQuery.isPending) {
    return <FullScreenSpinner />
  }
  if (seriesQuery.isError) {
    if (ConnectError.from(seriesQuery.error).code === Code.NotFound) {
      return <NotInLibrary message="This series isn't in the library" />
    }
    return (
      <FullScreenError
        message="Couldn't load this series."
        retryLabel="Try again"
        onRetry={() => void seriesQuery.refetch()}
      />
    )
  }
  const series = seriesQuery.data.series
  if (!series) {
    return <NotInLibrary message="This series isn't in the library" />
  }
  // A new key resets the chosen season when moving between series.
  return (
    <SeriesDetails
      key={series.id}
      series={series}
      details={seriesQuery.data}
      extraAction={
        <MyListButton
          title={{ kind: CatalogKind.SERIES, tmdbId: series.tmdbId }}
        />
      }
    />
  )
}

export const Route = createFileRoute('/_cinema/_shell/series/$seriesId')({
  component: SeriesPage,
})
