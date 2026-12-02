import { createFileRoute } from '@tanstack/react-router'
import {
  parseDiscoverKind,
  parseDiscoverSearch,
} from '#/components/sources/discover'
import { CachedDiscoverTitle } from '#/components/sources/discover-title'

function DiscoverTitlePage() {
  const params = Route.useParams()
  const { q = '' } = Route.useSearch()
  const kind = parseDiscoverKind(params.kind)
  const tmdbId = Number(params.tmdbId)

  return (
    <CachedDiscoverTitle
      // An unknown kind or ID matches nothing cached and shows the fresh-search state.
      kind={kind ?? 'movie'}
      tmdbId={kind && Number.isInteger(tmdbId) ? tmdbId : Number.NaN}
      query={q}
    />
  )
}

export const Route = createFileRoute('/_cinema/_shell/discover/$kind/$tmdbId')({
  validateSearch: parseDiscoverSearch,
  component: DiscoverTitlePage,
})
