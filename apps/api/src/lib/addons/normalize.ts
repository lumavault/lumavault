import type { z } from 'zod'

import {
  IMDB_ID_PREFIX,
  INFO_HASH_RE,
  STREAM_RESOURCE,
  TRACKER_SOURCE_PREFIX,
} from './constants.js'
import {
  hintText,
  is3d,
  isMultiAudio,
  isPreRelease,
  isUpscaled,
  matchesTitle,
  namesOtherEpisode,
  parseAudioCodec,
  parseContainer,
  parseHdr,
  parseLanguages,
  parsePackScope,
  parseReleaseGroup,
  parseReleaseType,
  parseResolution,
  parseSeeders,
  parseSize,
  parseVideoCodec,
} from './hints.js'
import {
  manifestSchema,
  metaEnvelopeSchema,
  streamSchema,
  streamsEnvelopeSchema,
  videoSchema,
  type StreamPayload,
} from './schemas.js'
import {
  AddonError,
  type AddonCandidate,
  type AddonCandidateSource,
  type AddonEpisode,
  type AddonEpisodeTitles,
  type AddonManifest,
  type AddonMediaKind,
  type AddonSizeScope,
} from './types.js'

const MEDIA_KINDS: readonly AddonMediaKind[] = ['movie', 'series']
const DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/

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

/**
 * Turns a stream list into candidates, silently skipping streams that cannot be used. The
 * title is the requested movie or series name, checked against each stream's name, and the
 * year is a movie's release year, or null for a series. With an episode's titles, a stream
 * whose file is named after another episode of the season does not match.
 */
export function normalizeStreams(
  body: unknown,
  title: string,
  year: number | null,
  episodeTitles: AddonEpisodeTitles | null = null,
): AddonCandidate[] {
  const envelope = parseOrInvalid(streamsEnvelopeSchema, body)
  const candidates: AddonCandidate[] = []
  for (const raw of envelope.streams) {
    const parsed = streamSchema.safeParse(raw)
    if (!parsed.success) {
      continue
    }
    const candidate = toCandidate(parsed.data, title, year, episodeTitles)
    if (candidate) {
      candidates.push(candidate)
    }
  }
  return candidates
}

/** Reads a Cinemeta series entry into its episodes, skipping any without a number. */
export function normalizeEpisodes(body: unknown): AddonEpisode[] {
  const videos = parseOrInvalid(metaEnvelopeSchema, body).meta?.videos ?? []
  const episodes: AddonEpisode[] = []
  for (const raw of videos) {
    const parsed = videoSchema.safeParse(raw)
    if (!parsed.success) {
      continue
    }
    const released = DATE_PREFIX_RE.exec(parsed.data.released ?? '')
    episodes.push({
      season: parsed.data.season,
      episode: parsed.data.episode,
      released: released ? released[0] : null,
    })
  }
  return episodes
}

function toCandidate(
  stream: StreamPayload,
  title: string,
  year: number | null,
  episodeTitles: AddonEpisodeTitles | null,
): AddonCandidate | null {
  const source = toSource(stream)
  if (!source) {
    return null
  }

  const filename = stream.behaviorHints?.filename?.trim() || null
  const bingeGroup = stream.behaviorHints?.bingeGroup?.trim() || null
  const body = (stream.title ?? stream.description)?.trim() || ''
  const bodyLines = body ? body.split('\n') : []
  const torrentTitle = bodyLines[0]?.trim() || ''
  const label = [stream.name?.trim(), body].filter(Boolean).join('\n')
  const text = [label, filename].filter(Boolean).join('\n')
  const hints = hintText(label, filename)
  const releaseType = parseReleaseType(hints)
  const packScope =
    source.kind === 'torrent'
      ? parsePackScope(torrentTitle, source.fileIndex, filename)
      : null
  const isPack = packScope === 'season' || packScope === 'series'
  const hintedSize = stream.behaviorHints?.videoSize
  const hasHintedSize = typeof hintedSize === 'number' && hintedSize > 0
  const sizeBytes = hasHintedSize ? Math.round(hintedSize) : parseSize(text)
  // Torrentio sizes the named file even inside a pack, so only a pack stream with no file
  // index is sized as the whole torrent.
  const namesFile = source.kind === 'torrent' && source.fileIndex !== null
  const sizeScope: AddonSizeScope | null =
    sizeBytes === null
      ? null
      : hasHintedSize || namesFile || !isPack
        ? 'file'
        : 'pack'
  // The filename names the exact file, so it beats a collection name for non-pack releases.
  // Season and series packs often omit the series name in the file basename, so check the body too.
  const titleLines =
    filename && !isPack
      ? [filename]
      : filename
        ? [filename, ...bodyLines]
        : bodyLines

  const resolution = isPreRelease(releaseType) ? null : parseResolution(hints)
  const videoCodec = parseVideoCodec(text)

  return {
    source,
    label,
    filename,
    resolution,
    releaseType,
    // Real 4K masters ship as HEVC or AV1, so a 2160p H.264 encode is almost always an upscale.
    upscaled:
      isUpscaled(hints) || (resolution === '2160p' && videoCodec === 'h264'),
    is3d: is3d(hints),
    languages: parseLanguages(hints, title),
    multiAudio: isMultiAudio(hints),
    titleMatch:
      matchesTitle(titleLines, title, year) &&
      !(
        episodeTitles &&
        namesOtherEpisode(
          filename ? [filename, ...bodyLines] : bodyLines,
          episodeTitles,
        )
      ),
    videoCodec,
    audioCodec: parseAudioCodec(text),
    container: parseContainer(label, filename),
    hdr: parseHdr(text),
    sizeBytes,
    sizeScope,
    seeders: parseSeeders(text),
    packScope,
    releaseGroup: parseReleaseGroup(torrentTitle, filename),
    bingeGroup,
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

function parseOrInvalid<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    throw new AddonError('invalid', 'Add-on returned an unexpected payload', {
      cause: parsed.error,
    })
  }
  return parsed.data
}
