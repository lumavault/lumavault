import type { AddressInfo } from 'node:net'
import { serve, type ServerType } from '@hono/node-server'
import { loadConfig } from '#/config.js'
import { REQUEST_ID_HEADER } from '#/constants.js'
import { currentRequestId, log } from '#/lib/logger.js'
import { parseRequestId, requestLog } from '#/server/request-log.js'
import { TEST_ENV } from '#test/support/context.js'
import { captureLogs } from '#test/support/logs.js'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function appTrusting(proxies?: string): Hono {
  const trust = loadConfig({
    ...TEST_ENV,
    LUMAVAULT_TRUSTED_PROXIES: proxies,
  }).trustProxy
  const app = new Hono()
  app.use('*', requestLog(trust))
  app.get('/work', (c) => {
    log().warn('inside')
    return c.json({ id: currentRequestId() })
  })
  return app
}

let server: ServerType | undefined

afterEach(() => {
  server?.close()
  server = undefined
  vi.restoreAllMocks()
})

// Serves the app on a real socket, so the request has a peer address to trust or not.
async function listen(app: Hono): Promise<string> {
  return new Promise((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () =>
      resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`),
    )
  })
}

describe('parseRequestId', () => {
  it('keeps short ids of letters, digits, dashes, and underscores only', () => {
    expect(parseRequestId('abc-123_DEF')).toBe('abc-123_DEF')
    expect(parseRequestId('a'.repeat(64))).toBe('a'.repeat(64))
    expect(parseRequestId('a'.repeat(65))).toBeUndefined()
    expect(parseRequestId('has space')).toBeUndefined()
    expect(parseRequestId('line\nbreak')).toBeUndefined()
    expect(parseRequestId('')).toBeUndefined()
    expect(parseRequestId(null)).toBeUndefined()
  })
})

describe('requestLog', () => {
  it('mints an id, tags lines with it, and echoes it in the response', async () => {
    const logs = captureLogs()
    const res = await appTrusting().request('/work', {
      headers: { [REQUEST_ID_HEADER]: 'from-anyone' },
    })
    const id = res.headers.get(REQUEST_ID_HEADER)
    expect(id).toMatch(UUID_V4)
    expect(await res.json()).toEqual({ id })
    expect(logs.lines('warn')).toEqual([
      expect.objectContaining({ msg: 'inside', request_id: id }),
    ])
  })

  it('keeps the id a trusted proxy sent', async () => {
    const base = await listen(appTrusting('127.0.0.1'))
    const res = await fetch(`${base}/work`, {
      headers: { [REQUEST_ID_HEADER]: 'caddy-1' },
    })
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe('caddy-1')
  })

  it('replaces the id an untrusted peer sent', async () => {
    const base = await listen(appTrusting('10.9.9.9'))
    const res = await fetch(`${base}/work`, {
      headers: { [REQUEST_ID_HEADER]: 'forged-1' },
    })
    expect(res.headers.get(REQUEST_ID_HEADER)).toMatch(UUID_V4)
  })
})
