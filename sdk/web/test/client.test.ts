import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { LumaVaultClient } from '#/index.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Records each request's headers and answers with an error, which is enough to see what was sent.
let server: Server
let baseUrl: string
const seen: IncomingHttpHeaders[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req.headers)
    res.writeHead(500).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server?.close()
})

describe('requestHeaders', () => {
  it('sends the extra headers on each call, read again every time, without overriding credentials', async () => {
    let n = 0
    const client = new LumaVaultClient({
      baseUrl,
      serviceKey: 'real-key',
      requestHeaders: () => ({
        'X-Request-Id': `req-${++n}`,
        'X-LumaVault-Service-Key': 'forged-key',
      }),
    })
    await client.getDiskUsage().catch(() => {})
    await client.readRange('obj', 0, 10).catch(() => {})

    expect(seen.map((h) => h['x-request-id'])).toEqual(['req-1', 'req-2'])
    expect(seen.map((h) => h['x-lumavault-service-key'])).toEqual([
      'real-key',
      'real-key',
    ])
  })
})
