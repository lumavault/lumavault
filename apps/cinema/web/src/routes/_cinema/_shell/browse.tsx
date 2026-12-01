import { createFileRoute } from '@tanstack/react-router'
import { BrowseTabs } from '#/components/browse/browse-tabs'
import { MoviesGrid, SeriesGrid } from '#/components/browse/title-grid'
import { parseBrowseSearch } from '#/lib/browse'

function BrowsePage() {
  const { tab, q = '' } = Route.useSearch()

  return (
    <div className="px-4 pt-24 pb-16 sm:px-8 lg:px-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-bold tracking-tight">
          {q ? `Results for “${q}”` : tab === 'series' ? 'Series' : 'Movies'}
        </h1>
        {/* The top bar's Movies and Series links switch tabs; a search needs its own switch to keep the query. */}
        {q ? <BrowseTabs tab={tab} q={q} /> : null}
      </div>
      {tab === 'series' ? (
        <SeriesGrid key={q} query={q} />
      ) : (
        <MoviesGrid key={q} query={q} />
      )}
    </div>
  )
}

export const Route = createFileRoute('/_cinema/_shell/browse')({
  validateSearch: parseBrowseSearch,
  component: BrowsePage,
})
