// Serves HMAC-signed HLS master and media playlists for Cinema playback with selectable
// audio tracks, because media elements and hls.js do not send Authorization Bearer headers.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { LumaVaultClient } from '@lumavault/sdk'
import { READ_TICKET_TTL_SECONDS } from '#/auth/constants.js'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import type { AudioTrackRow } from '#/data/cinema/audio/types.js'
import { getMediaFileById } from '#/data/cinema/media-file/get-media-file.js'
import { CINEMA_HLS_PATH } from '#/routes.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import type { Hono } from 'hono'

import {
  HLS_DEFAULT_BANDWIDTH,
  HLS_EXPIRES_PARAM,
  HLS_FALLBACK_SEGMENT_DURATION_SEC,
  HLS_LAYOUT_CACHE_MAX_ENTRIES,
  HLS_MIME_TYPE,
  HLS_SIGNATURE_CONTEXT,
  HLS_SIGNATURE_PARAM,
} from './constants.js'
import { createMediaUrlSigner, type SignedMediaUrl } from './convert.js'
import { parseFmp4Layout, type Fmp4Layout } from './hls-bmff.js'

export type HlsUrlSigner = (mediaFileId: string) => SignedMediaUrl

export interface CinemaHlsOptions {
  readRange?: (
    objectId: string,
    start: number,
    length: number,
  ) => Promise<Uint8Array>
  now?: () => number
}

function signature(secret: string, relPath: string, exp: string): string {
  return createHmac('sha256', secret)
    .update(`${HLS_SIGNATURE_CONTEXT}\n${relPath}\n${exp}`)
    .digest('base64url')
}

function signHlsPath(
  apiUrl: string,
  secret: string,
  relPath: string,
  expSeconds: number,
): string {
  const exp = String(expSeconds)
  const sig = signature(secret, relPath, exp)
  return `${apiUrl}${CINEMA_HLS_PATH}${relPath}?${HLS_EXPIRES_PARAM}=${exp}&${HLS_SIGNATURE_PARAM}=${sig}`
}

function verifyHlsQuery(
  secret: string,
  relPath: string,
  expParam: string | undefined,
  sigParam: string | undefined,
  nowSeconds: number,
): 200 | 401 | 403 {
  if (!expParam || !sigParam) {
    return 401
  }
  if (!/^\d+$/.test(expParam)) {
    return 403
  }
  const expected = Buffer.from(signature(secret, relPath, expParam))
  const actual = Buffer.from(sigParam)
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return 403
  }
  const exp = Number(expParam)
  if (!Number.isSafeInteger(exp) || nowSeconds > exp) {
    return 401
  }
  return 200
}

function escapeHlsAttr(value: string): string {
  return value.replace(/["\r\n]/g, '')
}

function renderMasterPlaylist(
  apiUrl: string,
  secret: string,
  mediaFileId: string,
  tracks: readonly AudioTrackRow[],
  expSeconds: number,
): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7']
  // HLS requires unique NAME values and at most one DEFAULT=YES within a group.
  const usedNames = new Set<string>()
  let defaultEmitted = false
  for (const track of tracks) {
    let name = escapeHlsAttr(
      track.label || track.language || `Track ${track.streamIndex + 1}`,
    )
    if (usedNames.has(name)) {
      name = `${name} (${track.streamIndex + 1})`
    }
    usedNames.add(name)
    const language = escapeHlsAttr(track.language || 'und')
    const isDefault = track.isDefault && !defaultEmitted ? 'YES' : 'NO'
    if (track.isDefault) {
      defaultEmitted = true
    }
    const uri = signHlsPath(
      apiUrl,
      secret,
      `/${mediaFileId}/audio/${track.id}.m3u8`,
      expSeconds,
    )
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="${name}",LANGUAGE="${language}",DEFAULT=${isDefault},AUTOSELECT=YES,URI="${uri}"`,
    )
  }

  const videoUri = signHlsPath(
    apiUrl,
    secret,
    `/${mediaFileId}/video.m3u8`,
    expSeconds,
  )
  const audioGroup = tracks.length > 0 ? ',AUDIO="audio"' : ''
  lines.push(
    `#EXT-X-STREAM-INF:BANDWIDTH=${HLS_DEFAULT_BANDWIDTH}${audioGroup}`,
  )
  lines.push(videoUri)
  return `${lines.join('\n')}\n`
}

function renderMediaPlaylist(
  gatewayUrl: string,
  sizeBytes: number,
  layout: Fmp4Layout,
): string {
  const maxDuration = layout.segments.reduce(
    (max, seg) => Math.max(max, seg.durationSeconds),
    0,
  )
  const targetDuration = Math.max(
    1,
    Math.ceil(maxDuration || HLS_FALLBACK_SEGMENT_DURATION_SEC),
  )

  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${targetDuration}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
  ]

  if (layout.initRange) {
    lines.push(
      `#EXT-X-MAP:URI="${gatewayUrl}",BYTERANGE="${layout.initRange.length}@${layout.initRange.offset}"`,
    )
  }

  if (layout.segments.length > 0) {
    for (const seg of layout.segments) {
      lines.push(`#EXTINF:${seg.durationSeconds.toFixed(6)},`)
      lines.push(`#EXT-X-BYTERANGE:${seg.length}@${seg.offset}`)
      lines.push(gatewayUrl)
    }
  } else if (layout.initRange && sizeBytes > layout.initRange.length) {
    const remaining = sizeBytes - layout.initRange.length
    lines.push(`#EXTINF:${HLS_FALLBACK_SEGMENT_DURATION_SEC.toFixed(6)},`)
    lines.push(`#EXT-X-BYTERANGE:${remaining}@${layout.initRange.length}`)
    lines.push(gatewayUrl)
  } else if (sizeBytes > 0) {
    lines.push(`#EXTINF:${HLS_FALLBACK_SEGMENT_DURATION_SEC.toFixed(6)},`)
    lines.push(`#EXT-X-BYTERANGE:${sizeBytes}@0`)
    lines.push(gatewayUrl)
  } else {
    lines.push(`#EXTINF:${HLS_FALLBACK_SEGMENT_DURATION_SEC.toFixed(6)},`)
    lines.push(gatewayUrl)
  }

  lines.push('#EXT-X-ENDLIST')
  return `${lines.join('\n')}\n`
}

/** Signs a Cinema media file ID into a short-lived HLS master playlist URL. */
export function createHlsUrlSigner(
  ctx: Pick<ModuleContext, 'config'>,
  now: () => number = Date.now,
): HlsUrlSigner {
  const { apiUrl, ticketSecret } = ctx.config
  return (mediaFileId) => {
    const expSeconds = Math.floor(now() / 1000) + READ_TICKET_TTL_SECONDS
    return {
      url: signHlsPath(
        apiUrl,
        ticketSecret,
        `/${mediaFileId}/master.m3u8`,
        expSeconds,
      ),
      expiresAt: new Date(expSeconds * 1000),
    }
  }
}

/** Mounts the HMAC-signed Cinema HLS master and media playlist routes on app. */
export function mountCinemaHlsRoutes(
  app: Hono,
  ctx: Pick<ModuleContext, 'config' | 'db' | 'gateway'>,
  options: CinemaHlsOptions = {},
): void {
  const now = options.now ?? Date.now
  const signMediaUrl = createMediaUrlSigner(ctx)
  const gatewayClient = new LumaVaultClient({
    baseUrl: ctx.config.gatewayInternalUrl,
    serviceKey: ctx.config.serviceKey,
  })
  const readRange =
    options.readRange ??
    ((objectId: string, start: number, length: number) =>
      gatewayClient.readRange(objectId, start, length))

  // Storage Core objects are immutable, so parsed fMP4 box layouts can be cached by object ID.
  const layoutCache = new Map<string, Fmp4Layout>()
  async function getFmp4Layout(
    objectId: string,
    sizeBytes: number,
  ): Promise<Fmp4Layout> {
    const cached = layoutCache.get(objectId)
    if (cached) {
      layoutCache.delete(objectId)
      layoutCache.set(objectId, cached)
      return cached
    }
    const layout = await parseFmp4Layout(objectId, sizeBytes, readRange)
    if (layoutCache.size >= HLS_LAYOUT_CACHE_MAX_ENTRIES) {
      const oldestKey = layoutCache.keys().next().value
      if (oldestKey !== undefined) {
        layoutCache.delete(oldestKey)
      }
    }
    layoutCache.set(objectId, layout)
    return layout
  }

  const playlistHeaders = {
    'content-type': HLS_MIME_TYPE,
    'cache-control': 'no-store',
  }

  app.get(`${CINEMA_HLS_PATH}/:mediaFileId/master.m3u8`, async (c) => {
    const mediaFileId = c.req.param('mediaFileId')
    const relPath = `/${mediaFileId}/master.m3u8`
    const status = verifyHlsQuery(
      ctx.config.ticketSecret,
      relPath,
      c.req.query(HLS_EXPIRES_PARAM),
      c.req.query(HLS_SIGNATURE_PARAM),
      Math.floor(now() / 1000),
    )
    if (status !== 200) {
      return c.body(null, status)
    }

    const media = await getMediaFileById(ctx.db, mediaFileId)
    if (!media || media.file.hlsVideoObjectId === null) {
      return c.body(null, 404)
    }

    const tracks = (
      await listAudioTracksByMediaFileId(ctx.db, mediaFileId)
    ).filter((track) => track.objectId !== null)

    const expSeconds = Math.floor(now() / 1000) + READ_TICKET_TTL_SECONDS
    const body = renderMasterPlaylist(
      ctx.config.apiUrl,
      ctx.config.ticketSecret,
      mediaFileId,
      tracks,
      expSeconds,
    )
    return c.body(body, 200, playlistHeaders)
  })

  app.get(`${CINEMA_HLS_PATH}/:mediaFileId/video.m3u8`, async (c) => {
    const mediaFileId = c.req.param('mediaFileId')
    const relPath = `/${mediaFileId}/video.m3u8`
    const status = verifyHlsQuery(
      ctx.config.ticketSecret,
      relPath,
      c.req.query(HLS_EXPIRES_PARAM),
      c.req.query(HLS_SIGNATURE_PARAM),
      Math.floor(now() / 1000),
    )
    if (status !== 200) {
      return c.body(null, status)
    }

    const media = await getMediaFileById(ctx.db, mediaFileId)
    if (!media || media.file.hlsVideoObjectId === null) {
      return c.body(null, 404)
    }

    const stored = await ctx.gateway.stat(media.file.hlsVideoObjectId)
    if (!stored) {
      return c.body(null, 404)
    }

    const sizeBytes = Number(stored.sizeBytes)
    const layout = await getFmp4Layout(media.file.hlsVideoObjectId, sizeBytes)
    const signed = signMediaUrl(media.file.hlsVideoObjectId)
    const body = renderMediaPlaylist(signed.url, sizeBytes, layout)
    return c.body(body, 200, playlistHeaders)
  })

  app.get(`${CINEMA_HLS_PATH}/:mediaFileId/audio/:trackFile`, async (c) => {
    const mediaFileId = c.req.param('mediaFileId')
    const trackFile = c.req.param('trackFile')
    if (!trackFile.endsWith('.m3u8')) {
      return c.body(null, 404)
    }
    const trackId = trackFile.slice(0, -'.m3u8'.length)
    const relPath = `/${mediaFileId}/audio/${trackId}.m3u8`
    const status = verifyHlsQuery(
      ctx.config.ticketSecret,
      relPath,
      c.req.query(HLS_EXPIRES_PARAM),
      c.req.query(HLS_SIGNATURE_PARAM),
      Math.floor(now() / 1000),
    )
    if (status !== 200) {
      return c.body(null, status)
    }

    const media = await getMediaFileById(ctx.db, mediaFileId)
    if (!media) {
      return c.body(null, 404)
    }

    const tracks = await listAudioTracksByMediaFileId(ctx.db, mediaFileId)
    const track = tracks.find(
      (item) => item.id === trackId && item.objectId !== null,
    )
    if (!track || !track.objectId) {
      return c.body(null, 404)
    }

    const stored = await ctx.gateway.stat(track.objectId)
    if (!stored) {
      return c.body(null, 404)
    }

    const sizeBytes = Number(stored.sizeBytes)
    const layout = await getFmp4Layout(track.objectId, sizeBytes)
    const signed = signMediaUrl(track.objectId)
    const body = renderMediaPlaylist(signed.url, sizeBytes, layout)
    return c.body(body, 200, playlistHeaders)
  })
}

export const module: ApiModule = {
  name: 'cinema-hls',
  http(app, ctx) {
    mountCinemaHlsRoutes(app, ctx)
  },
}
