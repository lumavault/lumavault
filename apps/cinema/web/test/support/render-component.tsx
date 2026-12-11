import type * as React from 'react'
import { createRouterTransport } from '@connectrpc/connect'
import { RpcProvider } from '@lumavault/ui/rpc'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render } from '@testing-library/react'

// Renders one component under a bare router and RPC provider, for components that use links and queries.
export function renderComponent(node: React.ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => node }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(
    <RpcProvider
      apiUrl="http://api.test"
      transport={createRouterTransport(() => {})}
    >
      <RouterProvider router={router} />
    </RpcProvider>,
  )
}
