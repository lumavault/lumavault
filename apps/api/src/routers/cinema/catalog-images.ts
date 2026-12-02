// Serves TMDB posters and backdrops for catalog search results through the API, so clients
// never load third-party image links. Links are HMAC-signed so the route cannot be used as an
// open relay to TMDB, and fetched images are cached in memory.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { CINEMA_CATALOG_IMAGE_PATH } from '#/routes.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import {
  ArtFetchError,
  fetchTmdbImageAtSize,
  type FetchedArtImage,
  type FetchTmdbImageOptions,
} from '#/workers/cinema-art/index.js'
import type { Hono } from 'hono'

import {
  CATALOG_IMAGE_CACHE_CONTROL,
  CATALOG_IMAGE_CACHE_MAX_BYTES,
  CATALOG_IMAGE_CACHE_TTL_MS,
  CATALOG_IMAGE_MAX_BYTES,
  CATALOG_IMAGE_SIGNATURE_CONTEXT,
  CATALOG_IMAGE_SIGNATURE_PARAM,
  CATALOG_IMAGE_SIZES,
} from './constants.js'

export type CatalogImageSlot = keyof typeof CATALOG_IMAGE_SIZES

/** Turns a relative TMDB image path into a signed API proxy link, or empty when there is none. */
export type CatalogImageUrlSigner = (
  slot: CatalogImageSlot,
  tmdbPath: string | null,
) => string

export interface CatalogImageProxyOptions {
  fetch?: typeof fetch
  imageBaseUrl?: string
  now?: () => number
}

function isSlot(value: string): value is CatalogImageSlot {
  return Object.hasOwn(CATALOG_IMAGE_SIZES, value)
}

function signature(secret: string, slot: CatalogImageSlot, path: string) {
  return createHmac('sha256', secret)
    .update(`${CATALOG_IMAGE_SIGNATURE_CONTEXT}\n${slot}\n${path}`)
    .digest('base64url')
}

function signatureMatches(
  secret: string,
  slot: CatalogImageSlot,
  path: string,
  given: string,
): boolean {
  const expected = Buffer.from(signature(secret, slot, path))
  const actual = Buffer.from(given)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** Signs relative TMDB paths into stable links on this API's public origin. */
export function createCatalogImageUrlSigner(
  ctx: Pick<ModuleContext, 'config'>,
): CatalogImageUrlSigner {
  const { apiUrl, ticketSecret } = ctx.config
  return (slot, tmdbPath) => {
    // TMDB image paths are a single file name, which is all the route accepts.
    if (!tmdbPath || tmdbPath.lastIndexOf('/') !== 0) {
      return ''
    }
    const file = encodeURIComponent(tmdbPath.slice(1))
    const sig = signature(ticketSecret, slot, tmdbPath)
    return `${apiUrl}${CINEMA_CATALOG_IMAGE_PATH}/${slot}/${file}?${CATALOG_IMAGE_SIGNATURE_PARAM}=${sig}`
  }
}

/** A time-limited in-memory image cache bounded by the total bytes it holds. */
class ImageCache {
  readonly #entries = new Map<
    string,
    { image: FetchedArtImage; expiresAt: number }
  >()
  #bytes = 0

  constructor(private readonly now: () => number) {}

  get(key: string): FetchedArtImage | undefined {
    const entry = this.#entries.get(key)
    if (!entry) {
      return undefined
    }
    this.#delete(key)
    if (this.now() >= entry.expiresAt) {
      return undefined
    }
    // Reinserting moves the entry to the newest end of the Map, which keeps eviction LRU.
    this.#entries.set(key, entry)
    this.#bytes += entry.image.bytes.byteLength
    return entry.image
  }

  set(key: string, image: FetchedArtImage): void {
    this.#delete(key)
    const size = image.bytes.byteLength
    while (this.#bytes + size > CATALOG_IMAGE_CACHE_MAX_BYTES) {
      const oldest = this.#entries.keys().next()
      if (oldest.done) {
        break
      }
      this.#delete(oldest.value)
    }
    this.#entries.set(key, {
      image,
      expiresAt: this.now() + CATALOG_IMAGE_CACHE_TTL_MS,
    })
    this.#bytes += size
  }

  #delete(key: string): void {
    const entry = this.#entries.get(key)
    if (entry) {
      this.#entries.delete(key)
      this.#bytes -= entry.image.bytes.byteLength
    }
  }
}

/** Mounts the signed, cached TMDB image proxy route on app. */
export function mountCatalogImageProxy(
  app: Hono,
  ctx: Pick<ModuleContext, 'config'>,
  options: CatalogImageProxyOptions = {},
): void {
  const cache = new ImageCache(options.now ?? Date.now)
  const fetchOptions: FetchTmdbImageOptions = {
    fetch: options.fetch,
    imageBaseUrl: options.imageBaseUrl,
    maxBytes: CATALOG_IMAGE_MAX_BYTES,
  }

  app.get(`${CINEMA_CATALOG_IMAGE_PATH}/:slot/:file`, async (c) => {
    const slot = c.req.param('slot')
    const path = `/${c.req.param('file')}`
    const sig = c.req.query(CATALOG_IMAGE_SIGNATURE_PARAM) ?? ''
    if (
      !isSlot(slot) ||
      !signatureMatches(ctx.config.ticketSecret, slot, path, sig)
    ) {
      return c.body(null, 403)
    }

    const key = `${slot}${path}`
    let image = cache.get(key)
    if (!image) {
      try {
        image = await fetchTmdbImageAtSize(
          slot,
          CATALOG_IMAGE_SIZES[slot],
          path,
          fetchOptions,
        )
      } catch (err) {
        if (err instanceof ArtFetchError) {
          return c.body(null, err.status === 404 ? 404 : 502)
        }
        throw err
      }
      cache.set(key, image)
    }

    // Fetched images are always backed by a plain ArrayBuffer, never a SharedArrayBuffer.
    return c.body(image.bytes as Uint8Array<ArrayBuffer>, 200, {
      'content-type': image.mimeType,
      'cache-control': CATALOG_IMAGE_CACHE_CONTROL,
      'x-content-type-options': 'nosniff',
    })
  })
}

export const module: ApiModule = {
  name: 'cinema-catalog-images',
  http(app, ctx) {
    mountCatalogImageProxy(app, ctx)
  },
}
