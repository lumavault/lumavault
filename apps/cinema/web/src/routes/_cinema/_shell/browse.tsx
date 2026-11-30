import { createFileRoute } from '@tanstack/react-router'

export type BrowseTab = 'movies' | 'series'

export interface BrowseSearch {
  tab: BrowseTab
}

function BrowsePage() {
  const { tab } = Route.useSearch()
  return <h1 className="sr-only">{tab === 'series' ? 'Series' : 'Movies'}</h1>
}

export const Route = createFileRoute('/_cinema/_shell/browse')({
  validateSearch: (search: Record<string, unknown>): BrowseSearch => ({
    tab: search.tab === 'series' ? 'series' : 'movies',
  }),
  component: BrowsePage,
})
