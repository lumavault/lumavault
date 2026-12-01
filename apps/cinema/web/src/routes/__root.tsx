import { Toaster } from '@lumavault/ui/components/ui/sonner'
import { createRootRoute, Outlet } from '@tanstack/react-router'
import { NotInLibrary } from '#/layout/not-in-library'

function RootLayout() {
  return (
    <>
      <Outlet />
      <Toaster />
    </>
  )
}

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: () => (
    <main>
      <NotInLibrary message="This page isn't in the library" />
    </main>
  ),
})
