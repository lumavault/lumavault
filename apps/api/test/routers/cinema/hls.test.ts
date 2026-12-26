import { randomUUID } from 'node:crypto'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import { READ_TICKET_TTL_SECONDS, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createObjectLayout } from '#/data/cinema/object-layout/create-object-layout.js'
import { listObjectLayouts } from '#/data/cinema/object-layout/get-object-layout.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaMediaFiles,
  cinemaObjectLayouts,
  cinemaSubtitleTracks,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import {
  HLS_EXPIRES_PARAM,
  HLS_MIME_TYPE,
  HLS_PLAYER_PARAM,
  HLS_SDH_CHARACTERISTICS,
  HLS_SIGNATURE_PARAM,
} from '#/routers/cinema/constants.js'
import { parseFmp4Layout } from '#/routers/cinema/hls-bmff.js'
import {
  createHlsUrlSigner,
  mountCinemaHlsRoutes,
  type MasterLinkOptions,
} from '#/routers/cinema/hls.js'
import { CINEMA_HLS_PATH } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import {
  APPLE_TV,
  CHROME_SDR,
  videoLayout,
  VIDEOS,
} from '#test/support/cinema-videos.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import {
  aacFmp4,
  eac3Fmp4,
  h264Fmp4,
  type SyntheticFmp4,
} from '#test/support/fmp4.js'
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { iamClient } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import { M3U8Parser } from 'hls.js'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser

// hls.js's PlaylistLevelType for the main and audio playlists.
const MAIN = 'main' as never
const AUDIO = 'audio' as never

// For tests whose title has one video, which every player gets. It decodes Dolby audio, so it
// is offered every audio group.
const ANY_PLAYER: MasterLinkOptions = {
  player: { profile: APPLE_TV, cap: null },
}

function path(url: string): string {
  const parsed = new URL(url)
  return `${parsed.pathname}${parsed.search}`
}

function parseLevel(body: string, url: string, type = MAIN) {
  return M3U8Parser.parseLevelPlaylist(body, url, 0, type, 0, null)
}

// Reads the expiry out of a Gateway read ticket (v1.<base64url json>.<mac>) in a segment URL.
function ticketExpiry(segmentUrl: string): number {
  const ticket = new URL(segmentUrl).searchParams.get('token')!
  const body = ticket.split('.')[1]!
  return (
    JSON.parse(Buffer.from(body, 'base64url').toString()) as { exp: number }
  ).exp
}

async function uploadToGateway(bytes: Uint8Array, filename: string) {
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const upload = await sdk.prepareUpload(bytes)
  const { uploadTicket } = await iamClient(
    app,
    superAdmin.headers,
  ).prepareUpload({
    app: 2, // App.CINEMA
    sizeBytes: BigInt(bytes.byteLength),
    sharedLibrary: true,
    manifestHash: upload.manifestHash,
  })
  const uploaded = await sdk.upload(upload, {
    namespace: Namespace.CINEMA,
    filename,
    mimeType: 'video/mp4',
    ticket: uploadTicket,
  })
  await database.db.insert(iamObjectClaims).values({
    objectId: uploaded.id,
    app: 'cinema',
    bytes: BigInt(bytes.byteLength),
  })
  return uploaded.id
}

async function claim(objectId: string, bytes: number) {
  await database.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: BigInt(bytes) })
}

// A media file with one video variant and one stored audio track per given object.
async function insertTitle(videoObjectId: string, audioObjectIds: string[]) {
  const mp4ObjectId = `obj-mp4-${randomUUID()}`
  await claim(mp4ObjectId, 1)
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({ objectId: mp4ObjectId, filename: 'movie.mp4', container: 'mp4' })
    .returning()
  await database.db
    .insert(cinemaVideoVariants)
    .values({ mediaFileId: file!.id, objectId: videoObjectId })
  if (audioObjectIds.length === 0) {
    return { file: file!, tracks: [] }
  }
  const tracks = await database.db
    .insert(cinemaAudioTracks)
    .values(
      audioObjectIds.map((objectId, index) => ({
        mediaFileId: file!.id,
        streamIndex: index,
        language: index === 0 ? 'en' : 'fr',
        label: index === 0 ? 'English' : 'French',
        codec: 'aac',
        channels: 2,
        isDefault: index === 0,
        objectId,
      })),
    )
    .returning()
  return { file: file!, tracks }
}

// Subtitle tracks of a media file, each with a claimed object; returns their object IDs.
async function insertSubtitles(
  mediaFileId: string,
  tracks: Array<{
    language: string | null
    label: string
    isDefault?: boolean
    isForced?: boolean
  }>,
): Promise<string[]> {
  const objectIds: string[] = []
  for (const track of tracks) {
    const objectId = `obj-vtt-${randomUUID()}`
    await claim(objectId, 1)
    await database.db
      .insert(cinemaSubtitleTracks)
      .values({ mediaFileId, objectId, ...track })
    objectIds.push(objectId)
  }
  return objectIds
}

// Saves the layout of each object, as the sweep does.
async function saveLayouts(objects: ReadonlyArray<[string, SyntheticFmp4]>) {
  for (const [id, object] of objects) {
    await createObjectLayout(
      database.db,
      id,
      await parseFmp4Layout(id, object.bytes.byteLength, async (_o, s, n) =>
        object.bytes.subarray(s, s + n),
      ),
    )
  }
}

// A Gateway that fails every call, to prove a request made none.
const noGateway = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error('unexpected Gateway call')
    },
  },
) as StorageGateway

function noReads(): never {
  throw new Error('unexpected Gateway read')
}

// Fake Gateway objects served from memory, counting stats and reads.
function memoryObjects(objects: Map<string, SyntheticFmp4>) {
  const counts = { stats: 0, reads: 0 }
  const gateway = {
    async stat(objectId: string) {
      counts.stats++
      const object = objects.get(objectId)
      return object ? { sizeBytes: BigInt(object.bytes.byteLength) } : null
    },
  } as unknown as StorageGateway
  const readRange = async (objectId: string, start: number, length: number) => {
    counts.reads++
    return objects.get(objectId)!.bytes.subarray(start, start + length)
  }
  return { gateway, readRange, counts }
}

beforeAll(async () => {
  database = await createTestDatabase()
  gw = await startTestGateway()
  ctx = createTestContext(database, {
    env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
  })
  app = createApp(ctx, await loadModules())

  superAdmin = await signUp(ctx, 'hls-super@example.com')
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, superAdmin.id))
}, 120_000)

beforeEach(async () => {
  await database.db.delete(cinemaObjectLayouts)
  await database.db.delete(cinemaAudioTracks)
  await database.db.delete(cinemaVideoVariants)
  await database.db.delete(cinemaMediaFiles)
})

afterAll(async () => {
  gw.stop()
  await database.close()
})

describe('Cinema HLS playlists', () => {
  it('serves master, media and I-frame playlists that hls.js parses, backed by Gateway byte ranges', async () => {
    const video = h264Fmp4()
    const en = aacFmp4()
    const fr = aacFmp4()
    const videoId = await uploadToGateway(video.bytes, 'movie.video.mp4')
    const enId = await uploadToGateway(en.bytes, 'audio-en.mp4')
    const frId = await uploadToGateway(fr.bytes, 'audio-fr.mp4')
    const { file } = await insertTitle(videoId, [enId, frId])

    const masterUrl = createHlsUrlSigner(ctx)(file.id, ANY_PLAYER).url
    const masterRes = await app.request(path(masterUrl))
    expect(masterRes.status).toBe(200)
    expect(masterRes.headers.get('content-type')).toBe(HLS_MIME_TYPE)
    expect(masterRes.headers.get('cache-control')).toBe('no-store')
    const masterBody = await masterRes.text()

    // Peak video rate is the second fragment: its bytes over 2 seconds.
    const videoPeak = Math.ceil((video.fragments[1]!.length * 8) / 2)
    const audioPeak = Math.ceil((en.fragments[1]!.length * 8) / 2)
    const averageOf = (object: SyntheticFmp4) =>
      Math.ceil(
        (object.fragments.reduce((sum, f) => sum + f.length, 0) * 8) /
          object.fragments.reduce((sum, f) => sum + f.durationSeconds, 0),
      )
    const average = averageOf(video) + Math.max(averageOf(en), averageOf(fr))
    const iframePeak = Math.ceil(
      Math.max(
        ...video.fragments.map((f) => (f.iframeLength * 8) / f.durationSeconds),
      ),
    )
    expect(masterBody).toContain(
      `#EXT-X-STREAM-INF:BANDWIDTH=${videoPeak + audioPeak},AVERAGE-BANDWIDTH=${average},CODECS="avc1.64001F,mp4a.40.2",RESOLUTION=1280x720,VIDEO-RANGE=SDR,FRAME-RATE=0.750,AUDIO="audio"\n`,
    )
    // A file with no subtitle tracks has no subtitles group.
    expect(masterBody).not.toContain('SUBTITLES')
    expect(masterBody).toContain(
      `#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=${iframePeak},CODECS="avc1.64001F",RESOLUTION=1280x720,VIDEO-RANGE=SDR,URI=`,
    )

    const master = M3U8Parser.parseMasterPlaylist(masterBody, masterUrl)
    expect(master.playlistParsingError).toBeNull()
    expect(master.levels).toHaveLength(1)
    const level = master.levels[0]!
    expect(level.videoCodec).toBe('avc1.64001F')
    expect(level.audioCodec).toBe('mp4a.40.2')
    expect(level.width).toBe(1280)
    expect(level.bitrate).toBe(videoPeak + audioPeak)
    expect(level.url).toContain(`/objects/${videoId}/media.m3u8`)
    const media = M3U8Parser.parseMasterPlaylistMedia(
      masterBody,
      masterUrl,
      master,
    )
    expect(
      media.AUDIO?.map((track) => [
        track.groupId,
        track.name,
        track.lang,
        track.default,
        track.channels,
      ]),
    ).toEqual([
      ['audio', 'English (Stereo)', 'en', true, '2'],
      ['audio', 'French (Stereo)', 'fr', false, '2'],
    ])
    expect(media.AUDIO?.[1]?.url).toContain(`/objects/${frId}/media.m3u8`)

    // The video media playlist names each fragment's byte range in the variant object.
    const videoBody = await (await app.request(path(level.url))).text()
    const videoDetails = parseLevel(videoBody, level.url)
    expect(
      videoDetails.fragments.map((f) => [f.byteRange, f.duration]),
    ).toEqual(
      video.fragments.map((f) => [
        [f.offset, f.offset + f.length],
        f.durationSeconds,
      ]),
    )
    const initUrl = videoDetails.fragments[0]!.initSegment!.url
    expect(initUrl).toContain(videoId)
    const initRes = await fetch(initUrl, {
      headers: { Range: `bytes=0-${video.initLength - 1}` },
    })
    expect(initRes.status).toBe(206)
    expect(new Uint8Array(await initRes.arrayBuffer())).toEqual(
      video.bytes.subarray(0, video.initLength),
    )

    // The I-frame playlist covers each fragment's moof, mdat header and first sample.
    const iframeUrl = /#EXT-X-I-FRAME-STREAM-INF:.*URI="([^"]+)"/.exec(
      masterBody,
    )![1]!
    const iframeBody = await (await app.request(path(iframeUrl))).text()
    expect(iframeBody).toContain('#EXT-X-I-FRAMES-ONLY')
    const iframeDetails = parseLevel(iframeBody, iframeUrl)
    expect(iframeDetails.fragments.map((f) => f.byteRange)).toEqual(
      video.fragments.map((f) => [f.offset, f.offset + f.iframeLength]),
    )
    const first = video.fragments[0]!
    const iframeRes = await fetch(iframeDetails.fragments[0]!.url, {
      headers: {
        Range: `bytes=${first.offset}-${first.offset + first.iframeLength - 1}`,
      },
    })
    expect(new Uint8Array(await iframeRes.arrayBuffer())).toEqual(
      video.bytes.subarray(first.offset, first.offset + first.iframeLength),
    )

    const frUrl = media.AUDIO![1]!.url
    const frDetails = parseLevel(
      await (await app.request(path(frUrl))).text(),
      frUrl,
      AUDIO,
    )
    expect(frDetails.fragments.map((f) => f.byteRange)).toEqual(
      fr.fragments.map((f) => [f.offset, f.offset + f.length]),
    )
  })

  it('offers each track in a stereo and a surround group when any track has an AAC fallback', async () => {
    const video = h264Fmp4()
    const surround = eac3Fmp4()
    const fallback = aacFmp4()
    const french = aacFmp4([
      { durations: [96_000], sizes: [400] },
      { durations: [96_000], sizes: [600] },
    ])
    const ids = {
      video: `obj-video-${randomUUID()}`,
      surround: `obj-eac3-${randomUUID()}`,
      fallback: `obj-fallback-${randomUUID()}`,
      french: `obj-fr-${randomUUID()}`,
    }
    const objects = new Map([
      [ids.video, video],
      [ids.surround, surround],
      [ids.fallback, fallback],
      [ids.french, french],
    ])
    for (const [id, object] of objects) {
      await claim(id, object.bytes.byteLength)
    }
    const { file } = await insertTitle(ids.video, [])
    await database.db.insert(cinemaAudioTracks).values([
      {
        mediaFileId: file.id,
        streamIndex: 1,
        language: 'eng',
        label: 'English 7.1',
        codec: 'eac3',
        channels: 8,
        isDefault: true,
        objectId: ids.surround,
        aacFallbackObjectId: ids.fallback,
      },
      {
        mediaFileId: file.id,
        streamIndex: 2,
        language: 'fr',
        label: 'French',
        codec: 'aac',
        channels: 2,
        isDefault: false,
        objectId: ids.french,
      },
    ])
    const memory = memoryObjects(objects)
    const groupsApp = new Hono()
    mountCinemaHlsRoutes(
      groupsApp,
      { ...ctx, gateway: memory.gateway },
      { readRange: memory.readRange },
    )
    const masterUrl = createHlsUrlSigner(ctx)(file.id, ANY_PLAYER).url
    const masterBody = await (await groupsApp.request(path(masterUrl))).text()

    const peak = (object: SyntheticFmp4) =>
      Math.ceil(
        Math.max(
          ...object.fragments.map((f) => (f.length * 8) / f.durationSeconds),
        ),
      )
    const variantLines = masterBody
      .split('\n')
      .filter((line) => line.startsWith('#EXT-X-STREAM-INF:'))
      .map((line) => line.replace(/AVERAGE-BANDWIDTH=\d+,/, ''))
    expect(variantLines).toEqual([
      `#EXT-X-STREAM-INF:BANDWIDTH=${peak(video) + peak(fallback)},CODECS="avc1.64001F,mp4a.40.2",RESOLUTION=1280x720,VIDEO-RANGE=SDR,FRAME-RATE=0.750,AUDIO="stereo"`,
      `#EXT-X-STREAM-INF:BANDWIDTH=${peak(video) + peak(surround)},CODECS="avc1.64001F,ec-3,mp4a.40.2",RESOLUTION=1280x720,VIDEO-RANGE=SDR,FRAME-RATE=0.750,AUDIO="surround"`,
    ])

    const master = M3U8Parser.parseMasterPlaylist(masterBody, masterUrl)
    expect(master.playlistParsingError).toBeNull()
    expect(master.levels.map((level) => level.attrs.AUDIO)).toEqual([
      'stereo',
      'surround',
    ])
    const media = M3U8Parser.parseMasterPlaylistMedia(
      masterBody,
      masterUrl,
      master,
    )
    const objectOf = (url: string) => /\/objects\/([^/]+)\//.exec(url)![1]
    expect(
      media.AUDIO?.map((track) => [
        track.groupId,
        track.name,
        track.lang,
        track.default,
        track.channels,
        objectOf(track.url),
      ]),
    ).toEqual([
      ['stereo', 'English (7.1)', 'en', true, '6', ids.fallback],
      ['stereo', 'French (Stereo)', 'fr', false, '2', ids.french],
      ['surround', 'English (7.1)', 'en', true, '8', ids.surround],
      ['surround', 'French (Stereo)', 'fr', false, '2', ids.french],
    ])
  })

  it('marks an Atmos track with CHANNELS 16/JOC and its AAC fallback with its channels', async () => {
    const video = h264Fmp4()
    const atmos = eac3Fmp4(undefined, true)
    const fallback = aacFmp4()
    const ids = {
      video: `obj-video-${randomUUID()}`,
      atmos: `obj-atmos-${randomUUID()}`,
      fallback: `obj-fallback-${randomUUID()}`,
    }
    const objects = new Map([
      [ids.video, video],
      [ids.atmos, atmos],
      [ids.fallback, fallback],
    ])
    for (const [id, object] of objects) {
      await claim(id, object.bytes.byteLength)
    }
    const { file } = await insertTitle(ids.video, [])
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: file.id,
      streamIndex: 1,
      language: 'eng',
      codec: 'eac3',
      channels: 6,
      isDefault: true,
      objectId: ids.atmos,
      aacFallbackObjectId: ids.fallback,
    })
    const memory = memoryObjects(objects)
    const atmosApp = new Hono()
    mountCinemaHlsRoutes(
      atmosApp,
      { ...ctx, gateway: memory.gateway },
      { readRange: memory.readRange },
    )
    const masterUrl = createHlsUrlSigner(ctx)(file.id, ANY_PLAYER).url
    const masterBody = await (await atmosApp.request(path(masterUrl))).text()
    const master = M3U8Parser.parseMasterPlaylist(masterBody, masterUrl)
    const media = M3U8Parser.parseMasterPlaylistMedia(
      masterBody,
      masterUrl,
      master,
    )
    expect(
      media.AUDIO?.map((track) => [track.groupId, track.channels]),
    ).toEqual([
      ['stereo', '6'],
      ['surround', '16/JOC'],
    ])
  })

  it('builds every playlist of a swept title from saved layouts with no Gateway reads', async () => {
    const video = h264Fmp4()
    const audio = aacFmp4()
    const videoId = `obj-video-${randomUUID()}`
    const audioId = `obj-audio-${randomUUID()}`
    await claim(videoId, video.bytes.byteLength)
    await claim(audioId, audio.bytes.byteLength)
    const { file } = await insertTitle(videoId, [audioId])
    for (const [id, object] of [
      [videoId, video],
      [audioId, audio],
    ] as const) {
      await createObjectLayout(
        database.db,
        id,
        await parseFmp4Layout(id, object.bytes.byteLength, async (_o, s, n) =>
          object.bytes.subarray(s, s + n),
        ),
      )
    }

    const offline = new Hono()
    mountCinemaHlsRoutes(
      offline,
      { ...ctx, gateway: noGateway },
      { readRange: noReads },
    )
    const masterBody = await (
      await offline.request(
        path(createHlsUrlSigner(ctx)(file.id, ANY_PLAYER).url),
      )
    ).text()
    expect(masterBody).toContain('CODECS="avc1.64001F,mp4a.40.2"')
    const links = [...masterBody.matchAll(/(http[^"\n]+\.m3u8\?[^"\n]+)/g)].map(
      (m) => m[1]!,
    )
    expect(links).toHaveLength(3)
    for (const link of links) {
      expect((await offline.request(path(link))).status).toBe(200)
    }
  })

  it('parses and saves a layout on first play when the sweep has not reached it', async () => {
    const video = h264Fmp4()
    const audio = aacFmp4()
    const videoId = `obj-video-${randomUUID()}`
    const audioId = `obj-audio-${randomUUID()}`
    await claim(videoId, video.bytes.byteLength)
    await claim(audioId, audio.bytes.byteLength)
    const { file } = await insertTitle(videoId, [audioId])
    const memory = memoryObjects(
      new Map([
        [videoId, video],
        [audioId, audio],
      ]),
    )
    const fallbackApp = new Hono()
    mountCinemaHlsRoutes(
      fallbackApp,
      { ...ctx, gateway: memory.gateway },
      { readRange: memory.readRange },
    )

    const master = path(createHlsUrlSigner(ctx)(file.id, ANY_PLAYER).url)
    expect((await fallbackApp.request(master)).status).toBe(200)
    expect(memory.counts.stats).toBe(2)
    const saved = await listObjectLayouts(database.db, [videoId, audioId])
    expect(saved.get(videoId)?.codec).toBe('avc1.64001F')
    expect(saved.get(videoId)?.fragments).toEqual(video.fragments)
    // Three frames over four seconds. Audio has no frame rate.
    expect(saved.get(videoId)?.frameRate).toBe(0.75)
    expect(saved.get(audioId)?.frameRate).toBeNull()
    expect(saved.get(audioId)?.codec).toBe('mp4a.40.2')

    const reads = memory.counts.reads
    expect((await fallbackApp.request(master)).status).toBe(200)
    expect(memory.counts.reads).toBe(reads)
  })

  it('signs child links and segment tickets to expire with their master', async () => {
    const clockMs = 1_700_000_000_000
    const video = h264Fmp4()
    const audio = aacFmp4()
    const videoId = `obj-video-${randomUUID()}`
    const audioId = `obj-audio-${randomUUID()}`
    await claim(videoId, video.bytes.byteLength)
    await claim(audioId, audio.bytes.byteLength)
    const { file } = await insertTitle(videoId, [audioId])
    const [subtitleId] = await insertSubtitles(file.id, [
      { language: 'en', label: 'English' },
    ])
    const memory = memoryObjects(
      new Map([
        [videoId, video],
        [audioId, audio],
      ]),
    )
    let nowMs = clockMs
    const clockApp = new Hono()
    mountCinemaHlsRoutes(
      clockApp,
      { ...ctx, gateway: memory.gateway },
      { readRange: memory.readRange, now: () => nowMs },
    )

    // A master signed for a week, as offline downloads will be.
    const weekSeconds = 7 * 24 * 60 * 60
    const signed = createHlsUrlSigner(ctx, () => clockMs)(file.id, {
      ...ANY_PLAYER,
      ttlSeconds: weekSeconds,
    })
    const masterExp = Math.floor(clockMs / 1000) + weekSeconds
    expect(signed.expiresAt.getTime()).toBe(masterExp * 1000)

    // Fetched an hour later, its children still carry the master's expiry.
    nowMs += 60 * 60 * 1000
    const masterBody = await (await clockApp.request(path(signed.url))).text()
    const links = [...masterBody.matchAll(/(http[^"\n]+\.m3u8\?[^"\n]+)/g)].map(
      (m) => m[1]!,
    )
    expect(links).toHaveLength(4)
    expect(links.some((link) => link.includes(subtitleId!))).toBe(true)
    for (const link of links) {
      expect(new URL(link).searchParams.get(HLS_EXPIRES_PARAM)).toBe(
        String(masterExp),
      )
      const body = await (await clockApp.request(path(link))).text()
      const segmentUrl = body
        .split('\n')
        .find((line) => line.startsWith('http'))!
      expect(ticketExpiry(segmentUrl)).toBe(masterExp)
    }

    nowMs = (masterExp + 1) * 1000
    expect((await clockApp.request(path(links[0]!))).status).toBe(401)
  })

  it('lists subtitle tracks in one group named by every variant, each a piece as long as the video', async () => {
    const video = h264Fmp4()
    const surround = eac3Fmp4()
    const fallback = aacFmp4()
    const ids = {
      video: `obj-video-${randomUUID()}`,
      surround: `obj-eac3-${randomUUID()}`,
      fallback: `obj-fallback-${randomUUID()}`,
    }
    const objects: Array<[string, SyntheticFmp4]> = [
      [ids.video, video],
      [ids.surround, surround],
      [ids.fallback, fallback],
    ]
    for (const [id, object] of objects) {
      await claim(id, object.bytes.byteLength)
    }
    await saveLayouts(objects)
    const { file } = await insertTitle(ids.video, [])
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: file.id,
      streamIndex: 1,
      language: 'en',
      label: 'English',
      codec: 'eac3',
      channels: 6,
      isDefault: true,
      objectId: ids.surround,
      aacFallbackObjectId: ids.fallback,
    })
    // Listed default first, then full before forced, then by label.
    const [english, sdh, spanish, subrip, forced] = await insertSubtitles(
      file.id,
      [
        { language: 'eng', label: 'English', isDefault: true },
        { language: 'en', label: 'English SDH' },
        { language: null, label: 'Español' },
        { language: 'en', label: 'SubRip' },
        { language: 'en', label: 'English', isForced: true },
      ],
    )

    const offline = new Hono()
    mountCinemaHlsRoutes(
      offline,
      { ...ctx, gateway: noGateway },
      { readRange: noReads },
    )
    const masterUrl = createHlsUrlSigner(ctx)(file.id, ANY_PLAYER).url
    const masterBody = await (await offline.request(path(masterUrl))).text()
    const lines = masterBody.split('\n')
    const subtitleLines = lines.filter((line) =>
      line.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES'),
    )
    const withoutUri = (line: string) => line.replace(/,URI="[^"]+"$/, '')
    expect(subtitleLines.map(withoutUri)).toEqual([
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English (1)",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO',
      `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English (CC)",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO,CHARACTERISTICS="${HLS_SDH_CHARACTERISTICS}"`,
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Spanish",LANGUAGE="es",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English (2)",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English (Forced)",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,FORCED=YES',
    ])
    const subtitleUrls = subtitleLines.map(
      (line) => /,URI="([^"]+)"$/.exec(line)![1]!,
    )
    expect(subtitleUrls.map((url) => new URL(url).pathname)).toEqual(
      [english, sdh, spanish, subrip, forced].map(
        (id) => `${CINEMA_HLS_PATH}/objects/${ids.video}/subtitles/${id}.m3u8`,
      ),
    )

    // Both the stereo and the surround variant name the one subtitles group.
    const variantLines = lines.filter((line) =>
      line.startsWith('#EXT-X-STREAM-INF:'),
    )
    expect(variantLines).toHaveLength(2)
    for (const line of variantLines) {
      expect(line).toMatch(/,SUBTITLES="subs"$/)
    }

    // hls.js reads the same group, names, languages and forced flags.
    const master = M3U8Parser.parseMasterPlaylist(masterBody, masterUrl)
    expect(master.playlistParsingError).toBeNull()
    const media = M3U8Parser.parseMasterPlaylistMedia(
      masterBody,
      masterUrl,
      master,
    )
    expect(
      media.SUBTITLES?.map((track) => [
        track.groupId,
        track.name,
        track.lang,
        track.default,
        track.autoselect,
        track.forced,
      ]),
    ).toEqual([
      ['subs', 'English (1)', 'en', false, true, false],
      ['subs', 'English (CC)', 'en', false, true, false],
      ['subs', 'Spanish', 'es', false, true, false],
      ['subs', 'English (2)', 'en', false, true, false],
      ['subs', 'English (Forced)', 'en', false, true, true],
    ])

    // The subtitle playlist is one finished WebVTT piece, as long as the video, linking to the
    // stored object through the Gateway.
    const duration = video.fragments.reduce(
      (sum, f) => sum + f.durationSeconds,
      0,
    )
    const forcedUrl = subtitleUrls[4]!
    const res = await offline.request(path(forcedUrl))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe(HLS_MIME_TYPE)
    const body = await res.text()
    const pieceUrl = body.split('\n').find((line) => line.startsWith('http'))!
    expect(body).toBe(
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        `#EXT-X-TARGETDURATION:${Math.ceil(duration)}`,
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        `#EXTINF:${duration.toFixed(6)},`,
        pieceUrl,
        '#EXT-X-ENDLIST',
        '',
      ].join('\n'),
    )
    expect(new URL(pieceUrl).origin).toBe(new URL(gw.baseUrl).origin)
    expect(pieceUrl).toContain(forced!)
    const details = parseLevel(body, forcedUrl, 'subtitle' as never)
    expect(details.fragments.map((f) => f.duration)).toEqual([duration])
    expect(details.live).toBe(false)

    // A subtitle link signed for another track is refused.
    const tampered = forcedUrl.replace(forced!, english!)
    expect((await offline.request(path(tampered))).status).toBe(403)
  })

  it('returns 401/403 for missing, tampered, cross-path, or expired HMAC signatures', async () => {
    let clockMs = 1_700_000_000_000
    const isolatedApp = new Hono()
    mountCinemaHlsRoutes(isolatedApp, ctx, { now: () => clockMs })

    const sign = createHlsUrlSigner(ctx, () => clockMs)
    const mediaFileId = randomUUID()
    const signed = new URL(sign(mediaFileId, ANY_PLAYER).url)
    const exp = signed.searchParams.get(HLS_EXPIRES_PARAM)!
    const sig = signed.searchParams.get(HLS_SIGNATURE_PARAM)!
    const request = (url: string) => isolatedApp.request(url)
    const withPlayer = `${signed.pathname}?${HLS_PLAYER_PARAM}=${signed.searchParams.get(HLS_PLAYER_PARAM)}`

    expect((await request(signed.pathname)).status).toBe(401)
    expect(
      (await request(`${withPlayer}&${HLS_EXPIRES_PARAM}=${exp}`)).status,
    ).toBe(401)
    expect(
      (await request(`${withPlayer}&${HLS_SIGNATURE_PARAM}=${sig}`)).status,
    ).toBe(401)
    expect(
      (
        await request(
          `${withPlayer}&${HLS_EXPIRES_PARAM}=abc&${HLS_SIGNATURE_PARAM}=${sig}`,
        )
      ).status,
    ).toBe(403)
    const badSig = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`
    expect(
      (
        await request(
          `${withPlayer}&${HLS_EXPIRES_PARAM}=${exp}&${HLS_SIGNATURE_PARAM}=${badSig}`,
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await request(
          `${withPlayer}&${HLS_EXPIRES_PARAM}=${Number(exp) + 100}&${HLS_SIGNATURE_PARAM}=${sig}`,
        )
      ).status,
    ).toBe(403)

    // A master signature never opens an object playlist, nor a media one an I-frame one.
    expect(
      (
        await request(
          `${CINEMA_HLS_PATH}/objects/${mediaFileId}/media.m3u8${signed.search}`,
        )
      ).status,
    ).toBe(403)

    clockMs += (READ_TICKET_TTL_SECONDS + 1) * 1000
    expect((await request(`${signed.pathname}${signed.search}`)).status).toBe(
      401,
    )
  })

  it('returns 404 for an unknown media file, a file without a variant, or an unknown object', async () => {
    const sign = createHlsUrlSigner(ctx)
    expect(
      (await app.request(path(sign(randomUUID(), ANY_PLAYER).url))).status,
    ).toBe(404)
    expect(
      (await app.request(path(sign('not-a-uuid', ANY_PLAYER).url))).status,
    ).toBe(404)

    const mp4ObjectId = `obj-mp4-${randomUUID()}`
    await claim(mp4ObjectId, 1)
    const [file] = await database.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: mp4ObjectId,
        filename: 'movie.mp4',
        container: 'mp4',
      })
      .returning()
    expect(
      (await app.request(path(sign(file!.id, ANY_PLAYER).url))).status,
    ).toBe(404)

    // An object link for an object the Gateway does not have.
    const memory = memoryObjects(new Map())
    const objectApp = new Hono()
    mountCinemaHlsRoutes(
      objectApp,
      { ...ctx, gateway: memory.gateway },
      { readRange: noReads },
    )
    const video = h264Fmp4()
    const videoId = `obj-video-${randomUUID()}`
    await claim(videoId, video.bytes.byteLength)
    const { file: titled } = await insertTitle(videoId, [])
    const masterBody = await (
      await objectApp.request(path(sign(titled.id, ANY_PLAYER).url))
    ).text()
    expect(masterBody).toContain(`#EXT-X-STREAM-INF:BANDWIDTH=5000000\n`)
    const videoLink = masterBody
      .split('\n')
      .find((line) => line.includes('/media.m3u8'))!
    expect((await objectApp.request(path(videoLink))).status).toBe(404)
  })

  it('parses a large object through bounded range reads', async () => {
    const large = h264Fmp4([
      { durations: [48_000], sizes: [140 * 1024] },
      { durations: [48_000], sizes: [140 * 1024] },
    ])
    expect(large.bytes.byteLength).toBeGreaterThan(256 * 1024)
    const rangeCalls: number[] = []
    const layout = await parseFmp4Layout(
      'obj-large',
      large.bytes.byteLength,
      async (_objectId, start, length) => {
        rangeCalls.push(length)
        return large.bytes.subarray(start, start + length)
      },
    )
    expect(layout.initLength).toBe(large.initLength)
    expect(layout.fragments).toEqual(large.fragments)
    expect(layout.codec).toBe('avc1.64001F')
    // mdat payloads are probed, never downloaded.
    expect(rangeCalls.every((length) => length <= 1024)).toBe(true)
  })
})

describe('surround audio by player', () => {
  // A title with one video and the given audio objects, all with saved layouts.
  async function insertSweptTitle(audio: SyntheticFmp4[]) {
    const objects = [h264Fmp4(), ...audio].map(
      (object): [string, SyntheticFmp4] => [`obj-${randomUUID()}`, object],
    )
    for (const [id, object] of objects) {
      await claim(id, object.bytes.byteLength)
    }
    await saveLayouts(objects)
    const [videoId, ...audioIds] = objects.map(([id]) => id)
    return { videoId: videoId!, audioIds }
  }

  // Each variant's audio group and codecs, and each audio rendition's group and object.
  async function audioOf(fileId: string, options: MasterLinkOptions) {
    const url = createHlsUrlSigner(ctx)(fileId, options).url
    const res = await app.request(path(url))
    expect(res.status).toBe(200)
    const body = await res.text()
    const master = M3U8Parser.parseMasterPlaylist(body, url)
    expect(master.playlistParsingError).toBeNull()
    const media = M3U8Parser.parseMasterPlaylistMedia(body, url, master)
    return {
      variants: master.levels.map((level) => [
        level.attrs.AUDIO,
        level.attrs.CODECS,
      ]),
      renditions: media.AUDIO?.map((track) => [
        track.groupId,
        /\/objects\/([^/]+)\//.exec(track.url)![1],
      ]),
    }
  }

  it('lists only the AAC group for a player that decodes no Dolby audio, and both for one that does or for one chosen video', async () => {
    const { videoId, audioIds } = await insertSweptTitle([
      eac3Fmp4(),
      aacFmp4(),
    ])
    const [surroundId, fallbackId] = audioIds
    const { file } = await insertTitle(videoId, [])
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: file.id,
      streamIndex: 1,
      language: 'en',
      label: 'English',
      codec: 'eac3',
      channels: 6,
      isDefault: true,
      objectId: surroundId,
      aacFallbackObjectId: fallbackId,
    })

    expect(
      await audioOf(file.id, { player: { profile: CHROME_SDR, cap: null } }),
    ).toEqual({
      variants: [['stereo', 'avc1.64001F,mp4a.40.2']],
      renditions: [['stereo', fallbackId]],
    })

    const both = {
      variants: [
        ['stereo', 'avc1.64001F,mp4a.40.2'],
        ['surround', 'avc1.64001F,ec-3'],
      ],
      renditions: [
        ['stereo', fallbackId],
        ['surround', surroundId],
      ],
    }
    expect(
      await audioOf(file.id, { player: { profile: APPLE_TV, cap: null } }),
    ).toEqual(both)
    expect(
      await audioOf(file.id, { player: { videoObjectId: videoId } }),
    ).toEqual(both)
  })

  it('lists the one audio group of a title with no surround track, whatever the player decodes', async () => {
    const { videoId, audioIds } = await insertSweptTitle([aacFmp4()])
    const { file } = await insertTitle(videoId, audioIds)
    for (const profile of [CHROME_SDR, APPLE_TV]) {
      expect(await audioOf(file.id, { player: { profile, cap: null } })).toEqual(
        {
          variants: [['audio', 'avc1.64001F,mp4a.40.2']],
          renditions: [['audio', audioIds[0]]],
        },
      )
    }
  })
})

describe('one ladder per player', () => {
  const COPIES = ['1920x1080', '1280x720', '854x480']

  // A title with the named videos, the original first, and one audio track.
  async function insertLadderTitle(...names: Array<keyof typeof VIDEOS>) {
    const objectIds: string[] = []
    for (const name of names) {
      const objectId = `obj-${name}-${randomUUID()}`
      const layout = videoLayout(VIDEOS[name])
      await claim(objectId, layout.sizeBytes)
      await createObjectLayout(database.db, objectId, layout)
      objectIds.push(objectId)
    }
    const audio = aacFmp4()
    const audioId = `obj-audio-${randomUUID()}`
    await claim(audioId, audio.bytes.byteLength)
    await saveLayouts([[audioId, audio]])
    const { file } = await insertTitle(objectIds[0]!, [audioId])
    for (const objectId of objectIds.slice(1)) {
      await createVideoVariant(database.db, file.id, objectId)
    }
    return { file, objectIds }
  }

  async function masterOf(fileId: string, options: MasterLinkOptions) {
    const url = createHlsUrlSigner(ctx)(fileId, options).url
    const res = await app.request(path(url))
    expect(res.status).toBe(200)
    const body = await res.text()
    const master = M3U8Parser.parseMasterPlaylist(body, url)
    expect(master.playlistParsingError).toBeNull()
    return { url, body, levels: master.levels }
  }

  async function sizes(
    fileId: string,
    profile: typeof APPLE_TV,
    cap: '4k' | '1080p' | '720p' | '480p' | null,
  ) {
    const { levels } = await masterOf(fileId, { player: { profile, cap } })
    return levels.map((level) => `${level.width}x${level.height}`)
  }

  it('gives every player the H.264 copies of a 4K HDR WEB-DL on Auto and Apple TV the original at a 4K cap', async () => {
    const { file } = await insertLadderTitle(
      'hevc_4k_hdr',
      'h264_1080p',
      'h264_720p',
      'h264_480p',
    )
    expect(await sizes(file.id, APPLE_TV, null)).toEqual(COPIES)
    expect(await sizes(file.id, CHROME_SDR, null)).toEqual(COPIES)

    const { body, levels } = await masterOf(file.id, {
      player: { profile: APPLE_TV, cap: '4k' },
    })
    expect(levels).toHaveLength(1)
    expect(body).toContain('VIDEO-RANGE=PQ,FRAME-RATE=24.000')
  })

  it('keeps a device that plays HEVC on a 1080p HEVC original on Auto until the 1080p copy exists', async () => {
    const h264Only = { ...CHROME_SDR, videoCodecs: ['h264'] }
    const partial = await insertLadderTitle('hevc_1080p', 'h264_480p')
    expect(await sizes(partial.file.id, CHROME_SDR, null)).toEqual([
      '1920x1080',
    ])
    expect(await sizes(partial.file.id, h264Only, null)).toEqual(['854x480'])

    const complete = await insertLadderTitle(
      'hevc_1080p',
      'h264_480p',
      'h264_1080p',
    )
    for (const profile of [CHROME_SDR, h264Only]) {
      const { levels } = await masterOf(complete.file.id, {
        player: { profile, cap: null },
      })
      expect(levels.map((level) => level.url.split('/').at(-2))).toEqual([
        complete.objectIds[2],
        complete.objectIds[1],
      ])
    }
  })

  it('gives Apple TV a remux and its 4K copy on Auto, highest first with an I-frame playlist each', async () => {
    const { file, objectIds } = await insertLadderTitle(
      'hevc_4k_hdr_remux',
      'h264_1080p',
      'h264_720p',
      'h264_480p',
      'hevc_4k_hdr',
    )
    const { body, levels } = await masterOf(file.id, {
      player: { profile: APPLE_TV, cap: null },
    })
    const originalLadder = [objectIds[0], objectIds[4]]
    expect(levels.map((level) => level.url.split('/').at(-2))).toEqual(
      originalLadder,
    )
    const iframes = [...body.matchAll(/objects\/([^/]+)\/iframes\.m3u8/g)]
    expect(iframes.map((match) => match[1])).toEqual(originalLadder)
  })

  it('gives Apple TV the HDR copies of a 4K HDR film at the tiers it has them, and an SDR browser the H.264 ones', async () => {
    const { file } = await insertLadderTitle(
      'hevc_4k_hdr',
      'h264_1080p',
      'h264_720p',
      'h264_480p',
      'hevc_1080p_hdr',
      'hevc_720p_hdr',
    )
    const listed = async (
      profile: typeof APPLE_TV,
      cap: '1080p' | '480p' | null,
    ) => {
      const { levels } = await masterOf(file.id, { player: { profile, cap } })
      return levels.map(
        (level) => `${level.height} ${level.attrs['VIDEO-RANGE']}`,
      )
    }
    expect(await listed(APPLE_TV, null)).toEqual([
      '2160 PQ',
      '1080 PQ',
      '720 PQ',
    ])
    expect(await listed(APPLE_TV, '1080p')).toEqual(['1080 PQ', '720 PQ'])
    expect(await listed(APPLE_TV, '480p')).toEqual(['480 SDR'])
    for (const cap of [null, '1080p'] as const) {
      expect(await listed(CHROME_SDR, cap)).toEqual([
        '1080 SDR',
        '720 SDR',
        '480 SDR',
      ])
    }
  })

  // hls.js skips an up-switch to a level whose frame rate is lower or missing.
  it('gives every quality one frame rate when the original was read before rates were saved', async () => {
    const { file, objectIds } = await insertLadderTitle(
      'h264_1080p',
      'h264_720p',
      'h264_480p',
    )
    const setRate = (objectId: string, frameRate: number | null) =>
      database.db
        .update(cinemaObjectLayouts)
        .set({ frameRate })
        .where(eq(cinemaObjectLayouts.objectId, objectId))
    await setRate(objectIds[0]!, null)
    await setRate(objectIds[1]!, 23.976)
    await setRate(objectIds[2]!, 23.977)

    const { body } = await masterOf(file.id, {
      player: { profile: CHROME_SDR, cap: null },
    })
    expect(body.match(/FRAME-RATE=[\d.]+/g)).toEqual(
      Array(3).fill('FRAME-RATE=23.976'),
    )
  })

  it('never lists HDR for Chrome on an SDR screen once copies exist, whatever the cap', async () => {
    const { file } = await insertLadderTitle('hevc_4k_hdr', 'h264_1080p')
    for (const cap of [null, '4k', '1080p', '480p'] as const) {
      const { body } = await masterOf(file.id, {
        player: { profile: CHROME_SDR, cap },
      })
      expect(body).not.toContain('VIDEO-RANGE=PQ')
    }
  })

  it('lists only the chosen video in a master signed for one, and nothing once it is gone', async () => {
    const { file, objectIds } = await insertLadderTitle(
      'hevc_4k_hdr',
      'h264_1080p',
      'h264_720p',
    )
    const player = { videoObjectId: objectIds[1]! }
    const { url, body, levels } = await masterOf(file.id, { player })
    expect(levels).toHaveLength(1)
    expect(levels[0]!.url).toContain(objectIds[1]!)
    expect(body).not.toContain(objectIds[0]!)
    expect(body).not.toContain(objectIds[2]!)

    await database.db
      .delete(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.objectId, objectIds[1]!))
    expect((await app.request(path(url))).status).toBe(404)
  })

  it('plays a title that is only 1080p at a 720p cap', async () => {
    const { file } = await insertLadderTitle('h264_1080p')
    expect(await sizes(file.id, CHROME_SDR, '720p')).toEqual(['1920x1080'])
  })

  it('leaves out a copy the sweep has not read yet instead of reading it', async () => {
    const { file } = await insertLadderTitle('h264_1080p')
    const copyId = `obj-unread-copy-${randomUUID()}`
    await claim(copyId, 1000)
    await createVideoVariant(database.db, file.id, copyId)

    const offline = new Hono()
    mountCinemaHlsRoutes(
      offline,
      { ...ctx, gateway: noGateway },
      { readRange: noReads },
    )
    const { url } = createHlsUrlSigner(ctx)(file.id, {
      player: { profile: CHROME_SDR, cap: null },
    })
    const body = await (await offline.request(path(url))).text()
    expect(body.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1)
    expect(body).not.toContain(copyId)
  })

  it('refuses a master link whose player was changed or removed', async () => {
    const { file } = await insertLadderTitle('h264_1080p')
    const sign = createHlsUrlSigner(ctx)
    const player = { profile: CHROME_SDR, cap: null }
    const other = new URL(
      sign(file.id, { player: { profile: APPLE_TV, cap: '4k' } }).url,
    ).searchParams.get(HLS_PLAYER_PARAM)!

    const changed = new URL(sign(file.id, { player }).url)
    changed.searchParams.set(HLS_PLAYER_PARAM, other)
    const removed = new URL(sign(file.id, { player }).url)
    removed.searchParams.delete(HLS_PLAYER_PARAM)
    for (const url of [changed, removed]) {
      expect((await app.request(path(url.href))).status).toBe(403)
    }
  })
})
