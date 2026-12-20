import { createFileRoute } from '@tanstack/react-router'
import { parseTitleKind, TitlePage } from '#/components/title/title-page'
import { NotInLibrary } from '#/layout/not-in-library'

const NOT_FOUND = "This title couldn't be found"

// TMDB IDs are positive int32 values on the wire.
const MAX_TMDB_ID = 2_147_483_647

function OutsideTitlePage() {
  const params = Route.useParams()
  const kind = parseTitleKind(params.kind)
  const tmdbId = /^[1-9]\d*$/.test(params.tmdbId) ? Number(params.tmdbId) : 0
  if (kind === undefined || tmdbId <= 0 || tmdbId > MAX_TMDB_ID) {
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
