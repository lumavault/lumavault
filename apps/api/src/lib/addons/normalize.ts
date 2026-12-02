import type { z } from 'zod'

import {
  IMDB_ID_PREFIX,
  INFO_HASH_RE,
  STREAM_RESOURCE,
  TRACKER_SOURCE_PREFIX,
} from './constants.js'
import {
  manifestSchema,
  streamSchema,
  streamsEnvelopeSchema,
  type StreamPayload,
} from './schemas.js'
import {
  AddonError,
  type AddonCandidate,
  type AddonCandidateSource,
  type AddonHdr,
  type AddonManifest,
  type AddonMediaKind,
  type AddonResolution,
  type AddonVideoCodec,
} from './types.js'

const MEDIA_KINDS: readonly AddonMediaKind[] = ['movie', 'series']

const RESOLUTION_PATTERNS: ReadonlyArray<readonly [RegExp, AddonResolution]> = [
  [/\b(?:2160p|4k|uhd)\b/i, '2160p'],
  [/\b1080[pi]\b/i, '1080p'],
  [/\b720p\b/i, '720p'],
  [/\b480p\b/i, '480p'],
]

const CODEC_PATTERNS: ReadonlyArray<readonly [RegExp, AddonVideoCodec]> = [
  [/\bav1\b/i, 'av1'],
  [/\b(?:hevc|[xh]\.?265)\b/i, 'hevc'],
  [/\b(?:avc|[xh]\.?264)\b/i, 'h264'],
]

const HDR_PATTERNS: ReadonlyArray<readonly [RegExp, AddonHdr]> = [
  [/\b(?:dolby[ ._-]?vision|dovi|dv)\b/i, 'dolby_vision'],
  [/\bhdr10(?:\+|plus)/i, 'hdr10plus'],
  [/\bhdr10\b/i, 'hdr10'],
  [/\bhdr\b/i, 'hdr'],
]

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB)\b/i
const SIZE_UNITS: Record<string, number> = {
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
}
const SEEDERS_PATTERNS: readonly RegExp[] = [
  /\u{1F464}\s*(\d+)/u,
  /\bseed(?:er)?s?\s*[:=]?\s*(\d+)/i,
]

/** Checks a manifest and keeps only what callers need. Throws unless it serves streams. */
export function normalizeManifest(body: unknown): AddonManifest {
  const manifest = parseOrInvalid(manifestSchema, body)
  const streamKinds = new Set<AddonMediaKind>()

  for (const resource of manifest.resources) {
    const name = typeof resource === 'string' ? resource : resource.name
    if (name !== STREAM_RESOURCE) {
      continue
    }
    const types =
      typeof resource === 'string'
        ? manifest.types
        : (resource.types ?? manifest.types)
    const prefixes =
      typeof resource === 'string'
        ? manifest.idPrefixes
        : (resource.idPrefixes ?? manifest.idPrefixes)
    if (!acceptsImdbIds(prefixes)) {
      continue
    }
    for (const kind of MEDIA_KINDS) {
      if (types.includes(kind)) {
        streamKinds.add(kind)
      }
    }
  }

  if (streamKinds.size === 0) {
    throw new AddonError(
      'invalid',
      'Add-on does not serve streams for movies or series',
    )
  }

  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version ?? '',
    description: manifest.description ?? '',
    streamKinds: MEDIA_KINDS.filter((kind) => streamKinds.has(kind)),
  }
}

/** Turns a stream list into candidates, silently skipping streams that cannot be used. */
export function normalizeStreams(body: unknown): AddonCandidate[] {
  const envelope = parseOrInvalid(streamsEnvelopeSchema, body)
  const candidates: AddonCandidate[] = []
  for (const raw of envelope.streams) {
    const parsed = streamSchema.safeParse(raw)
    if (!parsed.success) {
      continue
    }
    const candidate = toCandidate(parsed.data)
    if (candidate) {
      candidates.push(candidate)
    }
  }
  return candidates
}

function toCandidate(stream: StreamPayload): AddonCandidate | null {
  const source = toSource(stream)
  if (!source) {
    return null
  }

  const filename = stream.behaviorHints?.filename?.trim() || null
  const label = [stream.name, stream.title ?? stream.description]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join('\n')
  const text = [label, filename].filter(Boolean).join('\n')
  const hintedSize = stream.behaviorHints?.videoSize

  return {
    source,
    label,
    filename,
    resolution: firstMatch(RESOLUTION_PATTERNS, text),
    videoCodec: firstMatch(CODEC_PATTERNS, text),
    hdr: firstMatch(HDR_PATTERNS, text),
    sizeBytes:
      typeof hintedSize === 'number' && hintedSize > 0
        ? Math.round(hintedSize)
        : parseSize(text),
    seeders: parseSeeders(text),
  }
}

function toSource(stream: StreamPayload): AddonCandidateSource | null {
  const infoHash = stream.infoHash?.trim()
  if (infoHash && INFO_HASH_RE.test(infoHash)) {
    return {
      kind: 'torrent',
      infoHash: infoHash.toLowerCase(),
      fileIndex: stream.fileIdx ?? null,
      trackers: (stream.sources ?? [])
        .filter((s) => s.startsWith(TRACKER_SOURCE_PREFIX))
        .map((s) => s.slice(TRACKER_SOURCE_PREFIX.length))
        .filter(Boolean),
    }
  }

  const url = stream.url?.trim()
  if (url && URL.canParse(url) && new URL(url).protocol === 'https:') {
    return { kind: 'url', url }
  }
  return null
}

function acceptsImdbIds(prefixes: string[] | null | undefined): boolean {
  if (!prefixes || prefixes.length === 0) {
    return true
  }
  return prefixes.some(
    (p) => p.startsWith(IMDB_ID_PREFIX) || IMDB_ID_PREFIX.startsWith(p),
  )
}

function firstMatch<T>(
  patterns: ReadonlyArray<readonly [RegExp, T]>,
  text: string,
): T | null {
  for (const [re, value] of patterns) {
    if (re.test(text)) {
      return value
    }
  }
  return null
}

function parseSize(text: string): number | null {
  const match = SIZE_RE.exec(text)
  if (!match?.[1] || !match[2]) {
    return null
  }
  const amount = Number(match[1].replace(',', '.'))
  const unit = SIZE_UNITS[match[2].toLowerCase()]
  if (!Number.isFinite(amount) || amount <= 0 || !unit) {
    return null
  }
  return Math.round(amount * unit)
}

function parseSeeders(text: string): number | null {
  for (const re of SEEDERS_PATTERNS) {
    const match = re.exec(text)
    if (match?.[1]) {
      return Number(match[1])
    }
  }
  return null
}

function parseOrInvalid<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    throw new AddonError('invalid', 'Add-on returned an unexpected payload', {
      cause: parsed.error,
    })
  }
  return parsed.data
}
