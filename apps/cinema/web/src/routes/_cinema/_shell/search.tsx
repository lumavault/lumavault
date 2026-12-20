import { createFileRoute } from '@tanstack/react-router'
import { SearchView } from '#/components/search/search-view'
import { parseSearchPageSearch } from '#/lib/search'

export const Route = createFileRoute('/_cinema/_shell/search')({
  validateSearch: parseSearchPageSearch,
  component: () => <SearchView search={Route.useSearch()} />,
})
