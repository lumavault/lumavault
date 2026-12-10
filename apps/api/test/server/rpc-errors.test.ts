import {
  Code,
  ConnectError,
  createClient,
  createRouterTransport,
} from '@connectrpc/connect'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { hideUnexpectedErrors } from '#/server/rpc-errors.js'
import { captureLogs } from '#test/support/logs.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

// A client whose GetViewer call runs handler on a server that uses the interceptor.
function clientThatThrows(handler: () => never) {
  return createClient(
    IamService,
    createRouterTransport(
      (router) => router.rpc(IamService.method.getViewer, handler),
      { router: { interceptors: [hideUnexpectedErrors] } },
    ),
  )
}

async function rpcError(handler: () => never): Promise<ConnectError> {
  try {
    await clientThatThrows(handler).getViewer({})
  } catch (err) {
    return ConnectError.from(err)
  }
  throw new Error('expected the RPC to fail')
}

describe('hideUnexpectedErrors', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('logs a plain Error and sends the client a generic internal error', async () => {
    const logs = captureLogs()
    const cause = new Error('insert into "iam"."users" failed, params: secret')

    const err = await rpcError(() => {
      throw cause
    })

    expect(err.code).toBe(Code.Internal)
    expect(err.rawMessage).toBe('internal error')
    expect(logs.lines('error')).toEqual([
      expect.objectContaining({
        msg: 'rpc failed',
        rpc: '/lumavault.iam.v1.IamService/GetViewer',
        err: expect.objectContaining({ message: cause.message }),
      }),
    ])
  })

  it('passes a deliberate Connect error through unchanged without logging', async () => {
    const logs = captureLogs()

    const err = await rpcError(() => {
      throw new ConnectError('household not found', Code.NotFound)
    })

    expect(err.code).toBe(Code.NotFound)
    expect(err.rawMessage).toBe('household not found')
    expect(logs.lines()).toEqual([])
  })

  it('hides the text of a Connect error coded internal', async () => {
    const logs = captureLogs()

    const err = await rpcError(() => {
      throw new ConnectError('relation "x" does not exist', Code.Internal)
    })

    expect(err.code).toBe(Code.Internal)
    expect(err.rawMessage).toBe('internal error')
    expect(logs.lines('error')).toHaveLength(1)
  })

  it('reports a Postgres statement timeout as deadline exceeded', async () => {
    const logs = captureLogs()
    // Drizzle wraps the node-postgres error, which carries the SQLSTATE code.
    const pgErr = Object.assign(
      new Error('canceling statement due to statement timeout'),
      { code: '57014' },
    )

    const err = await rpcError(() => {
      throw new Error('Failed query: select 1', { cause: pgErr })
    })

    expect(err.code).toBe(Code.DeadlineExceeded)
    expect(err.rawMessage).toBe('request timed out')
    expect(logs.lines('error')).toHaveLength(1)
  })
})
