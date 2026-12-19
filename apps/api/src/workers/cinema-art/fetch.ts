import { retryHttp } from '#/lib/retry.js'

import {
  ALLOWED_ART_MIME_TYPES,
  ART_EXTENSION_MIME_TYPES,
  ART_FETCH_TIMEOUT_MS,
  ART_MIME_DEFAULT_EXTENSIONS,
  DEFAULT_TMDB_IMAGE_BASE_URL,
  MAX_ART_IMAGE_BYTES,
  TMDB_ART_FALLBACK_SIZES,
  TMDB_ART_SIZES,
} from './constants.js'

export type ArtKind = 'poster' | 'backdrop' | 'still' | 'photo'

export type ArtFetchErrorReason =
  'invalid_path' | 'rate_limited' | 'too_large' | 'unavailable'

/** Typed failure raised when downloading art from the TMDB image CDN fails. */
export class ArtFetchError extends Error {
  readonly reason: ArtFetchErrorReason
  readonly status?: number

  constructor(
    reason: ArtFetchErrorReason,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, { cause: options?.cause })
    this.name = 'ArtFetchError'
    this.reason = reason
    this.status = options?.status
  }
}

export interface FetchedArtImage {
  bytes: Uint8Array
  mimeType: string
  filename: string
}

export interface FetchTmdbImageOptions {
  imageBaseUrl?: string
  fetch?: typeof fetch
  timeoutMs?: number
  maxBytes?: number
  maxRetries?: number
  initialBackoffMs?: number
  maxBackoffMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

const UNSAFE_PATH_CHARS_RE = /[\x00-\x1f\x7f\s\\?#]/

/** Builds and validates a same-origin TMDB image URL for a relative TMDB art path. */
export function buildTmdbImageUrl(
  imageBaseUrl: string,
  size: string,
  path: string,
): URL {
  const trimmedPath = path.trim()
  if (
    !trimmedPath.startsWith('/') ||
    trimmedPath.startsWith('//') ||
    trimmedPath.includes('..') ||
    UNSAFE_PATH_CHARS_RE.test(trimmedPath)
  ) {
    throw new ArtFetchError(
      'invalid_path',
      `invalid TMDB image path: ${JSON.stringify(path)}`,
    )
  }

  const normalizedBase = imageBaseUrl.replace(/\/+$/, '')
  let base: URL
  let target: URL
  try {
    base = new URL(normalizedBase)
    target = new URL(`${normalizedBase}/${size}${trimmedPath}`)
  } catch (err) {
    throw new ArtFetchError('invalid_path', 'invalid TMDB image URL', {
      cause: err,
    })
  }
  if (target.origin !== base.origin) {
    throw new ArtFetchError(
      'invalid_path',
      'TMDB image path escaped base origin',
    )
  }
  return target
}

function resolveArtMimeType(
  contentTypeHeader: string | null,
  path: string,
  status: number,
): string {
  const rawType = contentTypeHeader?.split(';')[0]?.trim().toLowerCase()
  if (rawType && rawType !== 'application/octet-stream') {
    const normalized = rawType === 'image/jpg' ? 'image/jpeg' : rawType
    if (!ALLOWED_ART_MIME_TYPES.has(normalized)) {
      throw new ArtFetchError(
        'unavailable',
        `unexpected TMDB image content type: ${rawType}`,
        { status },
      )
    }
    return normalized
  }

  const dot = path.lastIndexOf('.')
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : ''
  const inferred = ART_EXTENSION_MIME_TYPES[ext]
  if (!inferred) {
    throw new ArtFetchError(
      'unavailable',
      'TMDB image response has no image content type',
      { status },
    )
  }
  return inferred
}

function resolveArtFilename(
  kind: ArtKind,
  path: string,
  mimeType: string,
): string {
  const basename = path.slice(path.lastIndexOf('/') + 1).trim()
  if (basename && basename !== '.' && basename !== '..') {
    return basename
  }
  const ext = ART_MIME_DEFAULT_EXTENSIONS[mimeType] ?? '.jpg'
  return `${kind}${ext}`
}

function tooLargeError(maxBytes: number, status: number): ArtFetchError {
  return new ArtFetchError(
    'too_large',
    `TMDB image exceeds maximum size of ${maxBytes} bytes`,
    { status },
  )
}

async function readBoundedBytes(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLengthHeader = res.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel()
      throw tooLargeError(maxBytes, res.status)
    }
  }

  let bytes: Uint8Array
  if (res.body) {
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel()
          throw tooLargeError(maxBytes, res.status)
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
  } else {
    bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength > maxBytes) {
      throw tooLargeError(maxBytes, res.status)
    }
  }

  if (bytes.byteLength === 0) {
    throw new ArtFetchError('unavailable', 'TMDB returned an empty image', {
      status: res.status,
    })
  }
  return bytes
}

/** Fetches one TMDB image at a given TMDB size tier, with no fallback size. */
export async function fetchTmdbImageAtSize(
  kind: ArtKind,
  size: string,
  path: string,
  options: FetchTmdbImageOptions,
): Promise<FetchedArtImage> {
  const imageBaseUrl = options.imageBaseUrl ?? DEFAULT_TMDB_IMAGE_BASE_URL
  const fetchFn = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? ART_FETCH_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? MAX_ART_IMAGE_BYTES
  const url = buildTmdbImageUrl(imageBaseUrl, size, path)

  let res: Response
  try {
    res = await retryHttp(
      () =>
        fetchFn(url, {
          method: 'GET',
          headers: { accept: 'image/*' },
          signal: AbortSignal.timeout(timeoutMs),
        }),
      {
        maxRetries: options.maxRetries,
        initialBackoffMs: options.initialBackoffMs,
        maxBackoffMs: options.maxBackoffMs,
        sleep: options.sleep,
        now: options.now,
      },
    )
  } catch (err) {
    throw new ArtFetchError('unavailable', 'TMDB image request failed', {
      cause: err,
    })
  }

  if (res.status === 429) {
    await res.body?.cancel()
    throw new ArtFetchError('rate_limited', 'TMDB image rate limit exceeded', {
      status: 429,
    })
  }

  if (!res.ok) {
    await res.body?.cancel()
    throw new ArtFetchError(
      'unavailable',
      `TMDB image request failed with status ${res.status}`,
      { status: res.status },
    )
  }

  let mimeType: string
  try {
    mimeType = resolveArtMimeType(
      res.headers.get('content-type'),
      path,
      res.status,
    )
  } catch (err) {
    await res.body?.cancel()
    throw err
  }

  let bytes: Uint8Array
  try {
    bytes = await readBoundedBytes(res, maxBytes)
  } catch (err) {
    if (err instanceof ArtFetchError) {
      throw err
    }
    throw new ArtFetchError('unavailable', 'failed reading TMDB image body', {
      status: res.status,
      cause: err,
    })
  }
  const filename = resolveArtFilename(kind, path, mimeType)
  return { bytes, mimeType, filename }
}

/**
 * Fetches one TMDB poster, backdrop, episode still, or person photo at its configured size.
 * Kinds fetched at original size fall back to their largest fixed TMDB size if the image exceeds maxBytes.
 */
export async function fetchTmdbImage(
  kind: ArtKind,
  path: string,
  options: FetchTmdbImageOptions = {},
): Promise<FetchedArtImage> {
  const primarySize: string = TMDB_ART_SIZES[kind]
  const fallbackSize: string = TMDB_ART_FALLBACK_SIZES[kind]
  try {
    return await fetchTmdbImageAtSize(kind, primarySize, path, options)
  } catch (err) {
    if (
      err instanceof ArtFetchError &&
      err.reason === 'too_large' &&
      fallbackSize !== primarySize
    ) {
      return fetchTmdbImageAtSize(kind, fallbackSize, path, options)
    }
    throw err
  }
}
