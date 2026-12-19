import { createFileRoute } from '@tanstack/react-router'
import { BrowseView } from '#/components/browse/browse-view'
import { parseBrowseSearch } from '#/lib/browse'

export const Route = createFileRoute('/_cinema/_shell/browse')({
  validateSearch: parseBrowseSearch,
  component: () => <BrowseView search={Route.useSearch()} />,
})
