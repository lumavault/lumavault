import type * as React from 'react'
import { TopBar } from '#/layout/top-bar'

// Pages start at the very top so hero art runs under the top bar.
export function CinemaShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-svh">
      <TopBar />
      <main>{children}</main>
    </div>
  )
}
