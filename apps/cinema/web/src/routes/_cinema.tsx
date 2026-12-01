import { AuthGuard } from '@lumavault/ui/auth'
import { FullScreenSpinner } from '@lumavault/ui/components/ui/custom/page-states'
import { createFileRoute, Outlet, useLocation } from '@tanstack/react-router'
import { cinemaConfig } from '#/config'
import { CinemaAccess } from '#/layout/cinema-access'
import { goToUrl } from '#/lib/navigation'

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
