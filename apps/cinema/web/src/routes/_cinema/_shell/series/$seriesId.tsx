import { createFileRoute } from '@tanstack/react-router'
import { TitlePage } from '#/components/title/title-page'

function SeriesPage() {
  const { seriesId } = Route.useParams()
  return (
    <TitlePage
      request={{
        title: {
          case: 'library',
          value: { target: { case: 'seriesId', value: seriesId } },
        },
      }}
      notFoundMessage="This series isn't in the library"
      errorMessage="Couldn't load this series."
    />
  )
}

export const Route = createFileRoute('/_cinema/_shell/series/$seriesId')({
  component: SeriesPage,
})
