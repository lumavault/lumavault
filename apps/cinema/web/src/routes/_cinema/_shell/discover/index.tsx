import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { parseDiscoverSearch } from '#/components/sources/discover'
import {
  DiscoverResults,
  DiscoverSearchField,
} from '#/components/sources/discover-results'

function DiscoverPage() {
  const { q = '' } = Route.useSearch()
  const navigate = useNavigate()

  return (
    <div className="px-4 pt-24 pb-16 sm:px-8 lg:px-12">
      <div className="mb-8 flex flex-col gap-5">
        <h1 className="text-3xl font-bold tracking-tight">Discover</h1>
        <DiscoverSearchField
          query={q}
          onQueryChange={(next) =>
            void navigate({
              to: '/discover',
              search: next ? { q: next } : {},
              replace: true,
            })
          }
        />
      </div>
      <DiscoverResults query={q} />
    </div>
  )
}

export const Route = createFileRoute('/_cinema/_shell/discover/')({
  validateSearch: parseDiscoverSearch,
  component: DiscoverPage,
})
