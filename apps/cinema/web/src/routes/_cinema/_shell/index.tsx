import { createFileRoute } from '@tanstack/react-router'

function HomePage() {
  return <h1 className="sr-only">Home</h1>
}

export const Route = createFileRoute('/_cinema/_shell/')({
  component: HomePage,
})
