import { createFileRoute } from '@tanstack/react-router'
import { parseTitleKind, TitlePage } from '#/components/title/title-page'
import { NotInLibrary } from '#/layout/not-in-library'

const NOT_FOUND = "This title couldn't be found"

function OutsideTitlePage() {
  const params = Route.useParams()
  const kind = parseTitleKind(params.kind)
  const tmdbId = Number(params.tmdbId)
  if (kind === undefined || !Number.isInteger(tmdbId) || tmdbId <= 0) {
    return <NotInLibrary message={NOT_FOUND} />
  }
  return (
    <TitlePage
      request={{ title: { case: 'tmdb', value: { kind, tmdbId } } }}
      notFoundMessage={NOT_FOUND}
      errorMessage="Couldn't load this title."
    />
  )
}

export const Route = createFileRoute('/_cinema/_shell/title/$kind/$tmdbId')({
  component: OutsideTitlePage,
})
