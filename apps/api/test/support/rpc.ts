// An IamService client that calls the Hono app in memory. Tests only.
import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { RPC_PREFIX } from '#/routes.js'
import type { Hono } from 'hono'

// In-memory requests have no socket, so each call claims to come from this loopback peer.
const TEST_PEER = { incoming: { socket: { remoteAddress: '127.0.0.1' } } }

export function iamClient(
  app: Hono,
  headers?: Headers,
  options: { useHttpGet?: boolean } = {},
): Client<typeof IamService> {
  return createClient(
    IamService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      useHttpGet: options.useHttpGet ?? false,
      fetch: async (input, init) =>
        app.request(new Request(input, init), undefined, TEST_PEER),
      interceptors: [
        (next) => (req) => {
          headers?.forEach((value, key) => req.header.set(key, value))
          return next(req)
        },
      ],
    }),
  )
}

// A well-formed manifest hash for PrepareUpload calls whose upload never reaches a real Gateway.
export const TEST_MANIFEST_HASH = 'a'.repeat(64)
