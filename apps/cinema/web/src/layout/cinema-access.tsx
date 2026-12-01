import type * as React from 'react'
import { useViewer } from '@lumavault/ui/household'
import { NotTurnedOn } from '#/layout/not-turned-on'
import { canWatchCinema } from '#/lib/access'

export function CinemaAccess({ children }: { children: React.ReactNode }) {
  const viewer = useViewer()
  if (!canWatchCinema(viewer)) {
    return <NotTurnedOn householdName={viewer.household?.name} />
  }
  return <>{children}</>
}
