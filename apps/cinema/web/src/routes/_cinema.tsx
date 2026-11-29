import type * as React from 'react'
import { AuthGuard } from '@lumavault/ui/auth'
import { FullScreenSpinner } from '@lumavault/ui/components/ui/custom/page-states'
import { useViewer } from '@lumavault/ui/household'
import { createFileRoute, Outlet, useLocation } from '@tanstack/react-router'
import { cinemaConfig } from '#/config'
import { NotTurnedOn } from '#/layout/not-turned-on'
import { canWatchCinema } from '#/lib/access'
import { goToUrl } from '#/lib/navigation'

function CinemaAccess({ children }: { children: React.ReactNode }) {
  const viewer = useViewer()
  if (!canWatchCinema(viewer)) {
    return <NotTurnedOn householdName={viewer.household?.name} />
  }
  return <>{children}</>
}

// Signs people in through the Portal and checks Cinema is on before any page renders.
function CinemaLayout() {
  const location = useLocation()
  const currentUrl = `${cinemaConfig.cinemaUrl.replace(/\/+$/, '')}${location.href}`

  return (
    <AuthGuard
      allowNoHousehold
      currentUrl={currentUrl}
      onRedirect={goToUrl}
      loadingFallback={<FullScreenSpinner />}
    >
      <CinemaAccess>
        <Outlet />
      </CinemaAccess>
    </AuthGuard>
  )
}

export const Route = createFileRoute('/_cinema')({
  component: CinemaLayout,
})
