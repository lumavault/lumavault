import * as React from 'react'
import type { Transport } from '@connectrpc/connect'
import { AuthProvider, type AuthClient } from '@lumavault/ui/auth'
import { RpcProvider } from '@lumavault/ui/rpc'
import type { QueryClient } from '@tanstack/react-query'
import {
  createRouter,
  RouterProvider,
  type RouterHistory,
} from '@tanstack/react-router'
import { cinemaConfig } from '#/config'
import { routeTree } from '#/routeTree.gen'

export function createCinemaRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    scrollRestoration: true,
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createCinemaRouter>
  }
}

export interface CinemaAppProps {
  transport?: Transport
  queryClient?: QueryClient
  authClient?: AuthClient
  router?: ReturnType<typeof createCinemaRouter>
}

// Cinema is dark only, so it skips the theme provider the Portal uses.
export function CinemaApp({
  transport,
  queryClient,
  authClient,
  router,
}: CinemaAppProps) {
  const [resolvedRouter] = React.useState(() => router ?? createCinemaRouter())

  return (
    <RpcProvider
      apiUrl={cinemaConfig.apiUrl}
      transport={transport}
      queryClient={queryClient}
    >
      <AuthProvider
        apiUrl={cinemaConfig.apiUrl}
        portalUrl={cinemaConfig.portalUrl}
        allowedOrigins={cinemaConfig.allowedOrigins}
        authClient={authClient}
      >
        <RouterProvider router={resolvedRouter} />
      </AuthProvider>
    </RpcProvider>
  )
}
