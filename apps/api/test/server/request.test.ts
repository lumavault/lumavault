import type { AddressInfo } from 'node:net'
import { serve, type ServerType } from '@hono/node-server'
import { loadConfig } from '#/config.js'
import { UNKNOWN_CLIENT_IP } from '#/constants.js'
import { clientIp, resolveClientIp, withClientIp } from '#/server/request.js'
import { TEST_ENV } from '#test/support/context.js'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'

function trusted(proxies?: string) {
  return loadConfig({ ...TEST_ENV, LUMAVAULT_TRUSTED_PROXIES: proxies })
    .trustProxy
}

describe('resolveClientIp', () => {
  it('uses the socket peer and ignores X-Forwarded-For from an untrusted peer', () => {
    expect(resolveClientIp('192.168.1.50', '6.6.6.6', trusted())).toBe(
      '192.168.1.50',
    )
    expect(
      resolveClientIp('192.168.1.50', '6.6.6.6', trusted('172.30.0.10')),
    ).toBe('192.168.1.50')
  })

  it('takes the entry the trusted proxy added, not the forgeable ones left of it', () => {
    expect(
      resolveClientIp(
        '172.30.0.10',
        '6.6.6.6, 203.0.113.7',
        trusted('172.30.0.10'),
      ),
    ).toBe('203.0.113.7')
  })

  it('trusts a proxy given as a subnet and walks past every trusted hop', () => {
    const subnet = trusted('172.30.0.0/24')
    expect(resolveClientIp('172.30.0.10', '203.0.113.7', subnet)).toBe(
      '203.0.113.7',
    )
    expect(
      resolveClientIp(
        '172.30.0.10',
        '6.6.6.6, 203.0.113.7, 172.30.0.11',
        subnet,
      ),
    ).toBe('203.0.113.7')
  })

  it('matches IPv6 and IPv4-mapped peers', () => {
    expect(resolveClientIp('::1', '203.0.113.7', trusted('::1'))).toBe(
      '203.0.113.7',
    )
    expect(
      resolveClientIp(
        '::ffff:172.30.0.10',
        '203.0.113.7',
        trusted('172.30.0.10'),
      ),
    ).toBe('203.0.113.7')
  })

  it('stops at the last trusted hop when the header is missing or malformed', () => {
    const proxy = trusted('172.30.0.10')
    expect(resolveClientIp('172.30.0.10', undefined, proxy)).toBe('172.30.0.10')
    expect(resolveClientIp('172.30.0.10', 'not-an-ip', proxy)).toBe(
      '172.30.0.10',
    )
  })

  it('knows nobody without a peer', () => {
    expect(
      resolveClientIp(undefined, '203.0.113.7', trusted('0.0.0.0/0')),
    ).toBe(UNKNOWN_CLIENT_IP)
  })
})

describe('clientIp', () => {
  async function ipFor(
    headers: Record<string, string>,
    proxies: string | undefined,
    peer?: string,
  ): Promise<string> {
    const app = new Hono()
    app.get('/', (c) => c.text(clientIp(c, trusted(proxies))))
    const env = peer ? { incoming: { socket: { remoteAddress: peer } } } : {}
    return (await app.request('/', { headers }, env)).text()
  }

  it('reads X-Forwarded-For only from a trusted peer', async () => {
    const forged = { 'x-forwarded-for': '6.6.6.6' }
    expect(await ipFor(forged, '127.0.0.1', '127.0.0.1')).toBe('6.6.6.6')
    expect(await ipFor(forged, '127.0.0.1', '192.168.1.50')).toBe(
      '192.168.1.50',
    )
  })

  it('ignores X-Forwarded-For when a request has no socket', async () => {
    expect(await ipFor({ 'x-forwarded-for': '6.6.6.6' }, '0.0.0.0/0')).toBe(
      UNKNOWN_CLIENT_IP,
    )
  })
})

describe('withClientIp', () => {
  let server: ServerType | undefined

  afterEach(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()))
    server = undefined
  })

  // Serves on loopback for real, so the socket peer is 127.0.0.1. The app echoes what it saw.
  async function start(proxies?: string): Promise<string> {
    const list = trusted(proxies)
    const app = new Hono()
    app.post('/', async (c) =>
      c.json({
        forwardedFor: c.req.header('x-forwarded-for') ?? null,
        clientIp: clientIp(c, list),
        body: await c.req.text(),
      }),
    )
    const listening = new Promise<AddressInfo>((resolve) => {
      server = serve(
        {
          fetch: withClientIp(app.fetch, list),
          hostname: '127.0.0.1',
          port: 0,
        },
        resolve,
      )
    })
    return `http://127.0.0.1:${(await listening).port}/`
  }

  async function call(url: string, forwardedFor?: string) {
    const res = await fetch(url, {
      method: 'POST',
      headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
      body: 'hello',
    })
    return res.json()
  }

  it('replaces a forged X-Forwarded-For from an untrusted peer with the peer address', async () => {
    const url = await start()
    expect(await call(url, '6.6.6.6')).toEqual({
      forwardedFor: '127.0.0.1',
      clientIp: '127.0.0.1',
      body: 'hello',
    })
  })

  it('keeps only the client address a trusted proxy reported', async () => {
    const url = await start('127.0.0.1')
    expect(await call(url, '6.6.6.6, 203.0.113.7')).toEqual({
      forwardedFor: '203.0.113.7',
      clientIp: '203.0.113.7',
      body: 'hello',
    })
  })

  it('trusts a proxy given as a subnet', async () => {
    const url = await start('127.0.0.0/8')
    expect(await call(url, '203.0.113.7')).toEqual({
      forwardedFor: '203.0.113.7',
      clientIp: '203.0.113.7',
      body: 'hello',
    })
  })
})
