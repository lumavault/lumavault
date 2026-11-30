import { Button } from '@lumavault/ui/components/ui/button'
import { createRootRoute, Link, Outlet } from '@tanstack/react-router'

function NotFoundPage() {
  return (
    <main className="flex min-h-svh flex-col items-start justify-center gap-5 px-6 sm:px-12">
      <h1 className="text-headline">This page isn't in the library</h1>
      <Button size="lg" className="h-10 px-4 text-sm" render={<Link to="/" />}>
        Back to Home
      </Button>
    </main>
  )
}

export const Route = createRootRoute({
  component: Outlet,
  notFoundComponent: NotFoundPage,
})
