import type { Config } from '#/config.js'
import {
  createCatalogImageUrlSigner,
  mountCatalogImageProxy,
} from '#/routers/cinema/catalog-images.js'
import { CATALOG_IMAGE_CACHE_TTL_MS } from '#/routers/cinema/constants.js'
import { CINEMA_CATALOG_IMAGE_PATH } from '#/routes.js'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'

const IMAGE_BASE_URL = 'https://images.example.test/t/p'
const API_URL = 'https://api.example.test'
const POSTER_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

const ctx = {
  config: {
    apiUrl: API_URL,
    ticketSecret: 'test-ticket-secret-that-is-32-bytes-or-more',
  } as Config,
}

let requested: string[]
let tmdbStatus: number
let clock: number
let app: Hono

function fakeTmdb(input: string | URL | Request): Promise<Response> {
  const url = String(input)
  requested.push(url)
  if (tmdbStatus !== 200) {
    return Promise.resolve(new Response(null, { status: tmdbStatus }))
  }
  return Promise.resolve(
    new Response(POSTER_BYTES, {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    }),
  )
}

function get(link: string): Promise<Response> {
  const url = new URL(link)
  return Promise.resolve(app.request(`${url.pathname}${url.search}`))
}

beforeEach(() => {
  requested = []
  tmdbStatus = 200
  clock = 1_000_000
  app = new Hono()
  mountCatalogImageProxy(app, ctx, {
    fetch: fakeTmdb as typeof fetch,
    imageBaseUrl: IMAGE_BASE_URL,
    now: () => clock,
  })
})

describe('createCatalogImageUrlSigner', () => {
  const sign = createCatalogImageUrlSigner(ctx)

  it('builds stable signed links on the API origin', () => {
    const link = sign('poster', '/abc.jpg')
    expect(link).toMatch(
      new RegExp(
        `^${API_URL}${CINEMA_CATALOG_IMAGE_PATH}/poster/abc\\.jpg\\?sig=[\\w-]+$`,
      ),
    )
    expect(sign('poster', '/abc.jpg')).toBe(link)
    expect(sign('backdrop', '/abc.jpg')).not.toBe(
      link.replace('/poster/', '/backdrop/'),
    )
  })

  it('returns empty for missing or nested paths', () => {
    expect(sign('poster', null)).toBe('')
    expect(sign('poster', '/a/b.jpg')).toBe('')
    expect(sign('poster', 'abc.jpg')).toBe('')
  })
})

describe('catalog image proxy', () => {
  const sign = createCatalogImageUrlSigner(ctx)

  it('fetches the fixed TMDB size and serves it with cache headers', async () => {
    const res = await get(sign('poster', '/abc.jpg'))

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/jpeg')
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(POSTER_BYTES)
    expect(requested).toEqual([`${IMAGE_BASE_URL}/w500/abc.jpg`])

    await get(sign('backdrop', '/abc.jpg'))
    expect(requested[1]).toBe(`${IMAGE_BASE_URL}/w1280/abc.jpg`)
  })

  it('serves repeat requests from memory until the entry expires', async () => {
    const link = sign('poster', '/abc.jpg')
    expect((await get(link)).status).toBe(200)
    expect((await get(link)).status).toBe(200)
    expect(requested).toHaveLength(1)

    clock += CATALOG_IMAGE_CACHE_TTL_MS
    expect((await get(link)).status).toBe(200)
    expect(requested).toHaveLength(2)
  })

  it('refuses unsigned, tampered, and unknown-slot links without calling TMDB', async () => {
    const link = sign('poster', '/abc.jpg')
    const sig = new URL(link).searchParams.get('sig')!

    expect((await get(link.split('?')[0]!)).status).toBe(403)
    expect((await get(link.replace('abc.jpg', 'other.jpg'))).status).toBe(403)
    expect((await get(link.replace('/poster/', '/backdrop/'))).status).toBe(403)
    expect(
      (
        await app.request(
          `${CINEMA_CATALOG_IMAGE_PATH}/still/abc.jpg?sig=${sig}`,
        )
      ).status,
    ).toBe(403)
    expect(requested).toEqual([])
  })

  it('maps TMDB failures to 404 or 502 and does not cache them', async () => {
    const link = sign('poster', '/abc.jpg')
    tmdbStatus = 404
    expect((await get(link)).status).toBe(404)

    tmdbStatus = 403
    expect((await get(link)).status).toBe(502)

    tmdbStatus = 200
    expect((await get(link)).status).toBe(200)
  })
})
