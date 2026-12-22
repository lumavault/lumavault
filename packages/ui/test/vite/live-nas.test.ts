// @vitest-environment node
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { liveNasApiProxy, liveNasHosts } from '#vite'
import { createServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  body: string
}

function request(
  url: string,
  headers: Record<string, string> = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    http
      .get(url, { headers }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (body += chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
        )
      })
      .on('error', reject)
  })
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    ),
  )
}

describe('liveNasApiProxy', () => {
  const hosts = liveNasHosts('nas.test', 'portal')
  let seen: http.IncomingHttpHeaders = {}
  let upstream: http.Server
  let vite: ViteDevServer
  let local = ''

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      seen = req.headers
      if (req.url === '/api/json') {
        res.setHeader('set-cookie', [
          '__Secure-session=abc; Domain=nas.test; Path=/; HttpOnly; Secure; SameSite=Lax',
        ])
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ url: `${hosts.apiOrigin}/api/cinema/hls/x` }))
        return
      }
      if (req.url === '/api/playlist') {
        res.setHeader('content-type', 'application/vnd.apple.mpegurl')
        res.end(`#EXTM3U\n${hosts.apiOrigin}/api/cinema/hls/a.m3u8\n`)
        return
      }
      res.setHeader('content-type', 'application/connect+json')
      res.end(`${hosts.apiOrigin} stays`)
    })
    const upstreamPort = await listen(upstream)

    vite = await createServer({
      configFile: false,
      logLevel: 'silent',
      server: {
        port: 0,
        proxy: {
          '/api': liveNasApiProxy({
            ...hosts,
            target: `http://127.0.0.1:${upstreamPort}`,
          }),
        },
      },
    })
    await vite.listen()
    const port = (vite.httpServer?.address() as AddressInfo).port
    local = `http://localhost:${port}`
  })

  afterAll(async () => {
    await vite.close()
    upstream.close()
  })

  it('sends the real web origin and asks for a plain body', async () => {
    await request(`${local}/api/json`, {
      origin: local,
      referer: `${local}/admin/cinema?tab=1`,
    })
    expect(seen.origin).toBe(hosts.webOrigin)
    expect(seen.referer).toBe(`${hosts.webOrigin}/admin/cinema?tab=1`)
    expect(seen['accept-encoding']).toBe('identity')
  })

  it('keeps the session cookie on localhost', async () => {
    const reply = await request(`${local}/api/json`)
    expect(reply.headers['set-cookie']).toEqual([
      '__Secure-session=abc; Path=/; HttpOnly; Secure; SameSite=Lax',
    ])
  })

  it('points API links in JSON and playlists back through the proxy', async () => {
    const json = await request(`${local}/api/json`)
    expect(JSON.parse(json.body)).toEqual({ url: `${local}/api/cinema/hls/x` })
    expect(json.headers['content-length']).toBe(
      String(Buffer.byteLength(json.body)),
    )

    const playlist = await request(`${local}/api/playlist`)
    expect(playlist.body).toBe(`#EXTM3U\n${local}/api/cinema/hls/a.m3u8\n`)
  })

  it('passes other bodies through untouched', async () => {
    const reply = await request(`${local}/api/stream`)
    expect(reply.body).toBe(`${hosts.apiOrigin} stays`)
  })
})
