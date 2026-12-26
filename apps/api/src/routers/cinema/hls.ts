// Serves HMAC-signed HLS master, media, I-frame and subtitle playlists for Cinema playback, because
// media elements and hls.js do not send Authorization Bearer headers. Playlists are built from saved
// object layouts, and every link under a master expires with it.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { LumaVaultClient } from '@lumavault/sdk'
import { READ_TICKET_TTL_SECONDS } from '#/auth/constants.js'
import { listAudioTracksByMediaFileId } from '#/data/cinema/audio/get-audio-tracks.js'
import type { AudioTrackRow } from '#/data/cinema/audio/types.js'
import { createObjectLayout } from '#/data/cinema/object-layout/create-object-layout.js'
import { listObjectLayouts } from '#/data/cinema/object-layout/get-object-layout.js'
import type { ObjectLayout } from '#/data/cinema/object-layout/types.js'
import { listActiveSubtitleTracksByMediaFileId } from '#/data/cinema/subtitle/get-subtitle.js'
import { listVideoVariantsByMediaFileId } from '#/data/cinema/video-variant/get-video-variant.js'
import type { DbOrTx } from '#/db/index.js'
import { log } from '#/lib/logger.js'
import { CINEMA_HLS_PATH } from '#/routes.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import type { Hono } from 'hono'

import {
  HLS_ATMOS_CHANNELS,
  HLS_AUDIO_GROUP,
  HLS_DEFAULT_BANDWIDTH,
  HLS_EXPIRES_PARAM,
  HLS_FALLBACK_SEGMENT_DURATION_SEC,
  HLS_MAX_FALLBACK_CHANNELS,
  HLS_MIME_TYPE,
  HLS_PLAYER_PARAM,
  HLS_SDH_CHARACTERISTICS,
  HLS_SIGNATURE_CONTEXT,
  HLS_SIGNATURE_PARAM,
  HLS_STEREO_AUDIO_GROUP,
  HLS_SUBTITLE_GROUP,
  HLS_SURROUND_AUDIO_GROUP,
} from './constants.js'
import { createMediaUrlSigner, type SignedMediaUrl } from './convert.js'
import { parseFmp4Layout, type ReadObjectRange } from './hls-bmff.js'
import {
  canonicalHlsLanguage,
  formatHlsAudioTrackNames,
  formatHlsSubtitleTracks,
} from './hls-labels.js'
import {
  planLadder,
  type LadderVideo,
  type PlayerProfile,
  type QualityCap,
} from './hls-ladder.js'

/** The player a master is built for, signed into its link. */
export interface MasterPlayer {
  profile: PlayerProfile
  cap: QualityCap
}

/** The one video a master lists, signed into its link. */
export interface ChosenVideo {
  videoObjectId: string
}

export interface MasterLinkOptions {
  // The player to build the ladder for, or the one video to list.
  player: MasterPlayer | ChosenVideo
  ttlSeconds?: number
}

export type HlsUrlSigner = (
  mediaFileId: string,
  options: MasterLinkOptions,
) => SignedMediaUrl

export interface CinemaHlsOptions {
  readRange?: ReadObjectRange
  now?: () => number
}

// One EXT-X tag's attributes in order, each value already formatted (quoted where needed).
export type HlsAttributes = Array<[name: string, value: string]>

/** A master playlist: renditions, variant streams and I-frame streams, in that order. */
export interface HlsMaster {
  media: HlsAttributes[]
  variants: Array<{ attributes: HlsAttributes; uri: string }>
  iframeStreams: HlsAttributes[]
}

// With onError, an object whose layout cannot be read is left out instead of failing the call.
type LoadLayouts = (
  objectIds: readonly string[],
  onError?: (err: unknown, objectId: string) => void,
) => Promise<Map<string, ObjectLayout>>

const VIDEO_RANGE_TO_HLS = { sdr: 'SDR', pq: 'PQ', hlg: 'HLG' } as const

type StoredAudioTrack = AudioTrackRow & { objectId: string }

/** One audio group: a rendition per track, in track order, so every group lists the same tracks. */
interface AudioGroup {
  id: string
  renditions: Array<{ objectId: string; channels: number }>
}

// Without fallbacks every track sits in one group. With any fallback, "stereo" holds each
// fallback (or the track itself) and "surround" each track as stored; stereo comes first. The
// surround group is left out for a player that does not decode it.
function audioGroups(
  tracks: readonly StoredAudioTrack[],
  surround: boolean,
): AudioGroup[] {
  if (tracks.length === 0) {
    return []
  }
  const stored = tracks.map((track) => ({
    objectId: track.objectId,
    channels: track.channels,
  }))
  if (!tracks.some((track) => track.aacFallbackObjectId)) {
    return [{ id: HLS_AUDIO_GROUP, renditions: stored }]
  }
  const stereo = tracks.map((track, index) =>
    track.aacFallbackObjectId
      ? {
          objectId: track.aacFallbackObjectId,
          channels: Math.min(track.channels, HLS_MAX_FALLBACK_CHANNELS),
        }
      : stored[index]!,
  )
  return [
    { id: HLS_STEREO_AUDIO_GROUP, renditions: stereo },
    ...(surround
      ? [{ id: HLS_SURROUND_AUDIO_GROUP, renditions: stored }]
      : []),
  ]
}

/**
 * Signs a link's path, expiry and one optional parameter. Each kind of link has its own context,
 * so a signature made for one kind never verifies as another's.
 */
export function linkSignature(
  context: string,
  secret: string,
  relPath: string,
  exp: string,
  param?: string,
): string {
  const signed = [context, relPath, exp]
  if (param !== undefined) {
    signed.push(param)
  }
  return createHmac('sha256', secret)
    .update(signed.join('\n'))
    .digest('base64url')
}

function signHlsPath(
  apiUrl: string,
  secret: string,
  relPath: string,
  expSeconds: number,
  player?: string,
): string {
  const exp = String(expSeconds)
  const query = new URLSearchParams({
    ...(player !== undefined && { [HLS_PLAYER_PARAM]: player }),
    [HLS_EXPIRES_PARAM]: exp,
    [HLS_SIGNATURE_PARAM]: linkSignature(
      HLS_SIGNATURE_CONTEXT,
      secret,
      relPath,
      exp,
      player,
    ),
  })
  return `${apiUrl}${CINEMA_HLS_PATH}${relPath}?${query}`
}

function encodePlayer(player: MasterPlayer | ChosenVideo): string {
  return Buffer.from(JSON.stringify(player)).toString('base64url')
}

// Only read once the link's signature proves this API wrote it.
function decodePlayer(param: string): MasterPlayer | ChosenVideo {
  return JSON.parse(Buffer.from(param, 'base64url').toString()) as
    MasterPlayer | ChosenVideo
}

/** The link's expiry in epoch seconds when it is authentic and current, else the status to return. */
export function verifyLinkQuery(
  context: string,
  secret: string,
  relPath: string,
  expParam: string | undefined,
  sigParam: string | undefined,
  nowSeconds: number,
  param?: string,
): { exp: number } | { status: 401 | 403 } {
  if (!expParam || !sigParam) {
    return { status: 401 }
  }
  if (!/^\d+$/.test(expParam)) {
    return { status: 403 }
  }
  const expected = Buffer.from(
    linkSignature(context, secret, relPath, expParam, param),
  )
  const actual = Buffer.from(sigParam)
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return { status: 403 }
  }
  const exp = Number(expParam)
  if (!Number.isSafeInteger(exp) || nowSeconds > exp) {
    return { status: 401 }
  }
  return { exp }
}

const verifyHlsQuery = verifyLinkQuery.bind(null, HLS_SIGNATURE_CONTEXT)

function quoted(value: string): string {
  return `"${value.replace(/["\r\n]/g, '')}"`
}

function attributeList(attributes: HlsAttributes): string {
  return attributes.map(([name, value]) => `${name}=${value}`).join(',')
}

/** Renders a master playlist, so later groups and attributes need no new renderer. */
export function renderMasterPlaylist(master: HlsMaster): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS']
  for (const media of master.media) {
    lines.push(`#EXT-X-MEDIA:${attributeList(media)}`)
  }
  for (const variant of master.variants) {
    lines.push(`#EXT-X-STREAM-INF:${attributeList(variant.attributes)}`)
    lines.push(variant.uri)
  }
  for (const iframe of master.iframeStreams) {
    lines.push(`#EXT-X-I-FRAME-STREAM-INF:${attributeList(iframe)}`)
  }
  return `${lines.join('\n')}\n`
}

// Peak bits per second over the fragments, measured on the bytes pick returns.
function peakBitrate(
  layout: ObjectLayout | undefined,
  pick: (fragment: ObjectLayout['fragments'][number]) => number,
): number {
  let peak = 0
  for (const fragment of layout?.fragments ?? []) {
    if (fragment.durationSeconds > 0) {
      peak = Math.max(peak, (pick(fragment) * 8) / fragment.durationSeconds)
    }
  }
  return Math.ceil(peak)
}

// Bits per second over the whole object, zero when its fragments are unknown.
function averageBitrate(layout: ObjectLayout | undefined): number {
  let length = 0
  let seconds = 0
  for (const fragment of layout?.fragments ?? []) {
    length += fragment.length
    seconds += fragment.durationSeconds
  }
  return seconds > 0 ? Math.ceil((length * 8) / seconds) : 0
}

function videoAttributes(video: ObjectLayout | undefined): HlsAttributes {
  const attributes: HlsAttributes = []
  if (video?.width && video.height) {
    attributes.push(['RESOLUTION', `${video.width}x${video.height}`])
  }
  if (video?.videoRange) {
    attributes.push(['VIDEO-RANGE', VIDEO_RANGE_TO_HLS[video.videoRange]])
  }
  return attributes
}

// CODECS must name every codec a player needs, so it is left out when any one is unknown.
function codecsAttribute(
  codecs: Array<string | null | undefined>,
): HlsAttributes {
  if (codecs.some((codec) => !codec)) {
    return []
  }
  return [['CODECS', quoted([...new Set(codecs)].join(','))]]
}

function mediaPlaylistHead(longestSegmentSeconds: number): string[] {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(longestSegmentSeconds))}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
  ]
}

function renderMediaPlaylist(
  segmentUrl: string,
  layout: ObjectLayout,
  iframesOnly: boolean,
): string {
  const maxDuration = layout.fragments.reduce(
    (max, fragment) => Math.max(max, fragment.durationSeconds),
    0,
  )
  const lines = mediaPlaylistHead(
    maxDuration || HLS_FALLBACK_SEGMENT_DURATION_SEC,
  )
  if (iframesOnly) {
    lines.push('#EXT-X-I-FRAMES-ONLY')
  }
  const initLength = layout.initLength ?? 0
  if (initLength > 0) {
    lines.push(`#EXT-X-MAP:URI="${segmentUrl}",BYTERANGE="${initLength}@0"`)
  }
  const push = (duration: number, length: number, offset: number) => {
    lines.push(`#EXTINF:${duration.toFixed(6)},`)
    lines.push(`#EXT-X-BYTERANGE:${length}@${offset}`)
    lines.push(segmentUrl)
  }
  for (const fragment of layout.fragments) {
    push(
      fragment.durationSeconds,
      iframesOnly ? fragment.iframeLength : fragment.length,
      fragment.offset,
    )
  }
  // An object with no fragments still plays as one segment after its init box.
  if (
    !iframesOnly &&
    layout.fragments.length === 0 &&
    layout.sizeBytes > initLength
  ) {
    push(
      HLS_FALLBACK_SEGMENT_DURATION_SEC,
      layout.sizeBytes - initLength,
      initLength,
    )
  }
  lines.push('#EXT-X-ENDLIST')
  return `${lines.join('\n')}\n`
}

// One WebVTT piece as long as the video, since the stored track is one whole-title file.
function renderSubtitlePlaylist(
  subtitleUrl: string,
  video: ObjectLayout,
): string {
  const duration =
    video.fragments.reduce((sum, f) => sum + f.durationSeconds, 0) ||
    HLS_FALLBACK_SEGMENT_DURATION_SEC
  const lines = mediaPlaylistHead(duration)
  lines.push(`#EXTINF:${duration.toFixed(6)},`, subtitleUrl, '#EXT-X-ENDLIST')
  return `${lines.join('\n')}\n`
}

/** Builds a Gateway range reader over the internal Gateway URL with the service key. */
export function createGatewayRangeReader(
  ctx: Pick<ModuleContext, 'config'>,
): ReadObjectRange {
  const client = new LumaVaultClient({
    baseUrl: ctx.config.gatewayInternalUrl,
    serviceKey: ctx.config.serviceKey,
  })
  return (objectId, start, length) => client.readRange(objectId, start, length)
}

/** Parses an object's layout from the Gateway, or returns null when the Gateway has no such object. */
export async function readObjectLayout(
  ctx: Pick<ModuleContext, 'gateway'>,
  objectId: string,
  readRange: ReadObjectRange,
): Promise<ObjectLayout | null> {
  const stored = await ctx.gateway.stat(objectId)
  if (!stored) {
    return null
  }
  return parseFmp4Layout(objectId, Number(stored.sizeBytes), readRange)
}

/** Loads saved layouts, and parses and saves those of objects the sweep has not reached yet. */
export function createLayoutLoader(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  readRange: ReadObjectRange,
): LoadLayouts {
  return async (objectIds, onError) => {
    const layouts = await listObjectLayouts(ctx.db, objectIds)
    for (const objectId of objectIds) {
      if (layouts.has(objectId)) {
        continue
      }
      try {
        const layout = await readObjectLayout(ctx, objectId, readRange)
        if (layout) {
          layouts.set(objectId, layout)
          // A failed save is only logged, since the parsed layout still serves this request.
          await createObjectLayout(ctx.db, objectId, layout).catch(
            (err: unknown) =>
              log().error(
                { err, object_id: objectId },
                'failed to save an object layout',
              ),
          )
        }
      } catch (err) {
        if (!onError) {
          throw err
        }
        onError(err, objectId)
      }
    }
    return layouts
  }
}

function logUnreadLayout(err: unknown, objectId: string): void {
  log().error({ err, object_id: objectId }, 'failed to read an object layout')
}

/**
 * A file's videos with their layouts, in the given order, the original first. A copy with no
 * saved layout stays unread, since reading a whole film would hold up playback. The sweep saves
 * it within a minute.
 */
export async function loadLadderVideos(
  db: DbOrTx,
  loadLayouts: LoadLayouts,
  objectIds: readonly string[],
): Promise<LadderVideo[]> {
  const [original, copies] = await Promise.all([
    loadLayouts(objectIds.slice(0, 1), logUnreadLayout),
    listObjectLayouts(db, objectIds.slice(1)),
  ])
  return objectIds.map((objectId) => ({
    objectId,
    layout: original.get(objectId) ?? copies.get(objectId),
  }))
}

/** Signs a Cinema media file ID and what to list into an HLS master playlist URL, by default for 6 hours. */
export function createHlsUrlSigner(
  ctx: Pick<ModuleContext, 'config'>,
  now: () => number = Date.now,
): HlsUrlSigner {
  const { apiUrl, ticketSecret } = ctx.config
  return (mediaFileId, { player, ttlSeconds = READ_TICKET_TTL_SECONDS }) => {
    const expSeconds = Math.floor(now() / 1000) + ttlSeconds
    return {
      url: signHlsPath(
        apiUrl,
        ticketSecret,
        `/${mediaFileId}/master.m3u8`,
        expSeconds,
        encodePlayer(player),
      ),
      expiresAt: new Date(expSeconds * 1000),
    }
  }
}

/** Mounts the HMAC-signed Cinema HLS master, media, I-frame and subtitle playlist routes on app. */
export function mountCinemaHlsRoutes(
  app: Hono,
  ctx: Pick<ModuleContext, 'config' | 'db' | 'gateway'>,
  options: CinemaHlsOptions = {},
): void {
  const now = options.now ?? Date.now
  const readRange = options.readRange ?? createGatewayRangeReader(ctx)
  const { apiUrl, ticketSecret } = ctx.config
  const playlistHeaders = {
    'content-type': HLS_MIME_TYPE,
    'cache-control': 'no-store',
  }

  const loadLayouts = createLayoutLoader(ctx, readRange)

  // Read tickets always last READ_TICKET_TTL_SECONDS from their signing time, so signing as of
  // that long before the link's expiry makes segment tickets expire with it.
  const segmentUrl = (objectId: string, expSeconds: number) =>
    createMediaUrlSigner(
      ctx,
      () => new Date((expSeconds - READ_TICKET_TTL_SECONDS) * 1000),
    )(objectId).url

  const objectLink = (objectId: string, kind: string, expSeconds: number) =>
    signHlsPath(
      apiUrl,
      ticketSecret,
      `/objects/${objectId}/${kind}.m3u8`,
      expSeconds,
    )

  // Names the video too, since the subtitle playlist's one piece is as long as the video.
  const subtitleLink = (
    videoObjectId: string,
    subtitleObjectId: string,
    expSeconds: number,
  ) =>
    signHlsPath(
      apiUrl,
      ticketSecret,
      `/objects/${videoObjectId}/subtitles/${subtitleObjectId}.m3u8`,
      expSeconds,
    )

  app.get(`${CINEMA_HLS_PATH}/:mediaFileId/master.m3u8`, async (c) => {
    const mediaFileId = c.req.param('mediaFileId')
    const playerParam = c.req.query(HLS_PLAYER_PARAM)
    const verified = verifyHlsQuery(
      ticketSecret,
      `/${mediaFileId}/master.m3u8`,
      c.req.query(HLS_EXPIRES_PARAM),
      c.req.query(HLS_SIGNATURE_PARAM),
      Math.floor(now() / 1000),
      playerParam,
    )
    if ('status' in verified) {
      return c.body(null, verified.status)
    }
    if (playerParam === undefined) {
      return c.body(null, 403)
    }
    const player = decodePlayer(playerParam)
    const variants = await listVideoVariantsByMediaFileId(ctx.db, mediaFileId)
    const allObjectIds = variants.map((variant) => variant.objectId)
    // Only a player's ladder needs every video. A chosen video that is gone leaves nothing to
    // list, since a download must never switch to another file.
    const videoObjectIds =
      'videoObjectId' in player
        ? allObjectIds.filter((id) => id === player.videoObjectId)
        : allObjectIds
    if (videoObjectIds.length === 0) {
      return c.body(null, 404)
    }
    const [allTracks, subtitleTracks] = await Promise.all([
      listAudioTracksByMediaFileId(ctx.db, mediaFileId),
      listActiveSubtitleTracksByMediaFileId(ctx.db, mediaFileId),
    ])
    const tracks = allTracks.filter(
      (track): track is StoredAudioTrack => track.objectId !== null,
    )
    // A link for one chosen video lists both groups, since the device that plays it is not known.
    const groups = audioGroups(
      tracks,
      'videoObjectId' in player || player.profile.surround,
    )
    // A track without a fallback is in both groups, so its object is listed once.
    const audioObjectIds = [
      ...new Set(
        groups.flatMap((group) =>
          group.renditions.map((rendition) => rendition.objectId),
        ),
      ),
    ]
    // A master without codecs still plays, so an unreadable layout only drops its attributes.
    const [stored, layouts] = await Promise.all([
      loadLadderVideos(ctx.db, loadLayouts, videoObjectIds),
      loadLayouts(audioObjectIds, logUnreadLayout),
    ])
    const videos =
      'profile' in player
        ? planLadder(stored, player.profile, player.cap).videos
        : stored
    // Copies keep the original's frame rate, so every line names the same one. hls.js never
    // switches up to a line with a lower or missing rate, and even rounding would make one lower.
    const frameRate = stored.find(({ layout }) => layout?.frameRate)?.layout
      ?.frameRate
    const exp = verified.exp

    // HLS requires unique NAME values and at most one DEFAULT=YES within a group, and a track
    // keeps the same NAME, LANGUAGE and DEFAULT in every group so players show it once.
    const names = formatHlsAudioTrackNames(tracks)
    const defaultIndex = tracks.findIndex((track) => track.isDefault)
    const media: HlsAttributes[] = groups.flatMap((group) =>
      group.renditions.map((rendition, index): HlsAttributes => [
        ['TYPE', 'AUDIO'],
        ['GROUP-ID', quoted(group.id)],
        ['NAME', quoted(names[index]!)],
        ['LANGUAGE', quoted(canonicalHlsLanguage(tracks[index]!.language))],
        ['DEFAULT', index === defaultIndex ? 'YES' : 'NO'],
        ['AUTOSELECT', 'YES'],
        [
          'CHANNELS',
          quoted(
            layouts.get(rendition.objectId)?.atmos
              ? HLS_ATMOS_CHANNELS
              : String(rendition.channels),
          ),
        ],
        ['URI', quoted(objectLink(rendition.objectId, 'media', exp))],
      ]),
    )

    // DEFAULT=NO so no player turns a track on because a release marked it default.
    // AUTOSELECT=YES lets Apple's automatic choice show forced lines and follow the Accessibility
    // caption setting.
    const subtitleNames = formatHlsSubtitleTracks(subtitleTracks)
    for (const [index, track] of subtitleTracks.entries()) {
      const { name, language, sdh } = subtitleNames[index]!
      const attributes: HlsAttributes = [
        ['TYPE', 'SUBTITLES'],
        ['GROUP-ID', quoted(HLS_SUBTITLE_GROUP)],
        ['NAME', quoted(name)],
      ]
      if (language !== 'und') {
        attributes.push(['LANGUAGE', quoted(language)])
      }
      attributes.push(
        ['DEFAULT', 'NO'],
        ['AUTOSELECT', 'YES'],
        ['FORCED', track.isForced ? 'YES' : 'NO'],
      )
      if (sdh) {
        attributes.push(['CHARACTERISTICS', quoted(HLS_SDH_CHARACTERISTICS)])
      }
      attributes.push([
        'URI',
        quoted(subtitleLink(videos[0]!.objectId, track.objectId, exp)),
      ])
      media.push(attributes)
    }

    const variantFor = (
      { objectId, layout: video }: LadderVideo,
      group: AudioGroup | undefined,
    ) => {
      const audio =
        group?.renditions.map((rendition) => layouts.get(rendition.objectId)) ??
        []
      const videoPeak = peakBitrate(video, (f) => f.length)
      const audioPeak = Math.max(
        0,
        ...audio.map((layout) => peakBitrate(layout, (f) => f.length)),
      )
      const attributes: HlsAttributes = [
        [
          'BANDWIDTH',
          String(videoPeak > 0 ? videoPeak + audioPeak : HLS_DEFAULT_BANDWIDTH),
        ],
      ]
      const videoAverage = averageBitrate(video)
      if (videoAverage > 0) {
        const audioAverage = Math.max(0, ...audio.map(averageBitrate))
        attributes.push([
          'AVERAGE-BANDWIDTH',
          String(videoAverage + audioAverage),
        ])
      }
      attributes.push(
        ...codecsAttribute([
          video?.codec,
          ...audio.map((layout) => layout?.codec),
        ]),
        ...videoAttributes(video),
      )
      if (frameRate) {
        attributes.push(['FRAME-RATE', frameRate.toFixed(3)])
      }
      if (group) {
        attributes.push(['AUDIO', quoted(group.id)])
      }
      if (subtitleTracks.length > 0) {
        attributes.push(['SUBTITLES', quoted(HLS_SUBTITLE_GROUP)])
      }
      return { attributes, uri: objectLink(objectId, 'media', exp) }
    }
    // One line per video and audio group, or per video when the file has no audio tracks.
    const streams = videos.flatMap((video) =>
      groups.length > 0
        ? groups.map((group) => variantFor(video, group))
        : [variantFor(video, undefined)],
    )

    const iframeStreams = videos.flatMap(
      ({ objectId, layout }): HlsAttributes[] =>
        layout && layout.fragments.length > 0
          ? [
              [
                [
                  'BANDWIDTH',
                  String(peakBitrate(layout, (f) => f.iframeLength)),
                ],
                ...codecsAttribute([layout.codec]),
                ...videoAttributes(layout),
                ['URI', quoted(objectLink(objectId, 'iframes', exp))],
              ],
            ]
          : [],
    )

    const body = renderMasterPlaylist({
      media,
      variants: streams,
      iframeStreams,
    })
    return c.body(body, 200, playlistHeaders)
  })

  for (const kind of ['media', 'iframes'] as const) {
    app.get(`${CINEMA_HLS_PATH}/objects/:objectId/${kind}.m3u8`, async (c) => {
      const objectId = c.req.param('objectId')
      const verified = verifyHlsQuery(
        ticketSecret,
        `/objects/${objectId}/${kind}.m3u8`,
        c.req.query(HLS_EXPIRES_PARAM),
        c.req.query(HLS_SIGNATURE_PARAM),
        Math.floor(now() / 1000),
      )
      if ('status' in verified) {
        return c.body(null, verified.status)
      }
      const layout = (await loadLayouts([objectId])).get(objectId)
      if (!layout) {
        return c.body(null, 404)
      }
      const body = renderMediaPlaylist(
        segmentUrl(objectId, verified.exp),
        layout,
        kind === 'iframes',
      )
      return c.body(body, 200, playlistHeaders)
    })
  }

  app.get(
    `${CINEMA_HLS_PATH}/objects/:objectId/subtitles/:subtitleFile{[^/]+\\.m3u8}`,
    async (c) => {
      const objectId = c.req.param('objectId')
      const subtitleObjectId = c.req
        .param('subtitleFile')
        .slice(0, -'.m3u8'.length)
      const verified = verifyHlsQuery(
        ticketSecret,
        `/objects/${objectId}/subtitles/${subtitleObjectId}.m3u8`,
        c.req.query(HLS_EXPIRES_PARAM),
        c.req.query(HLS_SIGNATURE_PARAM),
        Math.floor(now() / 1000),
      )
      if ('status' in verified) {
        return c.body(null, verified.status)
      }
      const video = (await loadLayouts([objectId])).get(objectId)
      if (!video) {
        return c.body(null, 404)
      }
      const body = renderSubtitlePlaylist(
        segmentUrl(subtitleObjectId, verified.exp),
        video,
      )
      return c.body(body, 200, playlistHeaders)
    },
  )
}

export const module: ApiModule = {
  name: 'cinema-hls',
  http(app, ctx) {
    mountCinemaHlsRoutes(app, ctx)
  },
}
