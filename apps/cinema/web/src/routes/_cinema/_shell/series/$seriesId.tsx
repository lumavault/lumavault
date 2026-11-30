import { createFileRoute } from '@tanstack/react-router'

function SeriesPage() {
  return <h1 className="sr-only">Series</h1>
}

// Placeholder so links type-check until LUM-134 builds this page.
export const Route = createFileRoute('/_cinema/_shell/series/$seriesId')({
  component: SeriesPage,
})
