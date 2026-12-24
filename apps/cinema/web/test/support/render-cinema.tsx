import { create } from '@bufbuild/protobuf'
import {
  Code,
  ConnectError,
  createRouterTransport,
  type ServiceImpl,
} from '@connectrpc/connect'
import {
  CinemaService,
  GetHomeResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  App,
  GetViewerResponseSchema,
  IamService,
  Role,
  type GetViewerResponse,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import type { AuthClient } from '@lumavault/ui/auth'
import { createQueryClient } from '@lumavault/ui/rpc'
import { createMemoryHistory } from '@tanstack/react-router'
import { render } from '@testing-library/react'
import { CinemaApp, createCinemaRouter } from '#/router'
import { vi } from 'vitest'

export function makeViewer(
  overrides: {
    enabledApps?: App[]
    noHousehold?: boolean
    isSuperAdmin?: boolean
  } = {},
): GetViewerResponse {
  return create(GetViewerResponseSchema, {
    user: {
      id: 'user-1',
      name: 'Vishrut',
      email: 'vishrut@example.com',
      isSuperAdmin: overrides.isSuperAdmin ?? false,
    },
    household: overrides.noHousehold
      ? undefined
      : {
          id: 'house-1',
          name: 'Agrawal Home',
          ownerUserId: 'user-1',
          allowance: {
            storageCapBytes: 100n * 1024n ** 3n,
            enabledApps: overrides.enabledApps ?? [App.PHOTOS, App.CINEMA],
            memberLimit: 4,
          },
        },
    role: overrides.noHousehold ? Role.UNSPECIFIED : Role.MEMBER,
  })
}

export function createFakeAuthClient(): AuthClient {
  return {
    signOut: vi.fn(async () => ({ data: {} })),
  } as unknown as AuthClient
}

export interface RenderCinemaOptions {
  initialPath?: string
  viewer?: GetViewerResponse
  unauthenticated?: boolean
  iamHandlers?: Partial<ServiceImpl<typeof IamService>>
  cinemaHandlers?: Partial<ServiceImpl<typeof CinemaService>>
  sourcesHandlers?: Partial<ServiceImpl<typeof CinemaSourcesService>>
}

export function renderCinema(options: RenderCinemaOptions = {}) {
  const transport = createRouterTransport(({ service }) => {
    service(IamService, {
      getViewer: () => {
        if (options.unauthenticated) {
          throw new ConnectError('sign in required', Code.Unauthenticated)
        }
        return options.viewer ?? makeViewer()
      },
      ...options.iamHandlers,
    })
    service(CinemaService, {
      getHome: () => create(GetHomeResponseSchema),
      ...options.cinemaHandlers,
    })
    service(CinemaSourcesService, { ...options.sourcesHandlers })
  })
  const history = createMemoryHistory({
    initialEntries: [options.initialPath ?? '/'],
  })
  const router = createCinemaRouter(history)
  const authClient = createFakeAuthClient()
  const queryClient = createQueryClient()

  const rendered = render(
    <CinemaApp
      transport={transport}
      queryClient={queryClient}
      authClient={authClient}
      router={router}
    />,
  )

  return { ...rendered, router, history, authClient, queryClient }
}
