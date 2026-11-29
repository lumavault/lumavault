import { createFileRoute, Outlet } from '@tanstack/react-router'
import { CinemaShell } from '#/layout/cinema-shell'

function ShellLayout() {
  return (
    <CinemaShell>
      <Outlet />
    </CinemaShell>
  )
}

// Every page except the player, which takes the whole screen.
export const Route = createFileRoute('/_cinema/_shell')({
  component: ShellLayout,
})
