import { randomUUID } from 'node:crypto'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import { READ_TICKET_TTL_SECONDS, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  HLS_EXPIRES_PARAM,
  HLS_MIME_TYPE,
  HLS_SIGNATURE_PARAM,
} from '#/routers/cinema/constants.js'
import { parseFmp4Layout } from '#/routers/cinema/hls-bmff.js'
import {
  createHlsUrlSigner,
  mountCinemaHlsRoutes,
} from '#/routers/cinema/hls.js'
import { CINEMA_HLS_PATH } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { iamClient } from '#test/support/rpc.js'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength)
  new DataView(out.buffer).setUint32(0, out.byteLength, false)
  out.set(Buffer.from(type, 'ascii'), 4)
  out.set(payload, 8)
  return out
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function makeMdhd(timescale: number): Uint8Array {
  // FullBox version 0 (4 bytes) + creation/mod (8) + timescale (4) + duration (4) + lang/pad (4)
  const payload = new Uint8Array(24)
  new DataView(payload.buffer).setUint32(12, timescale, false)
  return makeBox('mdhd', payload)
}

function makeTfhd(defaultSampleDuration: number): Uint8Array {
  // FullBox flags 0x000008 (default-sample-duration-present) + track_ID (4) + default_sample_duration (4)
  const payload = new Uint8Array(12)
  const view = new DataView(payload.buffer)
  view.setUint32(0, 0x000008, false)
  view.setUint32(4, 1, false)
  view.setUint32(8, defaultSampleDuration, false)
  return makeBox('tfhd', payload)
}

function makeTrun(sampleDurations: number[]): Uint8Array {
  // FullBox flags 0x000100 (sample-duration-present) + sample_count (4) + per-sample duration (4 each)
  const payload = new Uint8Array(8 + sampleDurations.length * 4)
  const view = new DataView(payload.buffer)
  view.setUint32(0, 0x000100, false)
  view.setUint32(4, sampleDurations.length, false)
  sampleDurations.forEach((dur, idx) => {
    view.setUint32(8 + idx * 4, dur, false)
  })
  return makeBox('trun', payload)
}

// Builds a valid fragmented MP4 with ftyp + moov (timescale 48000) and two moof+mdat fragments.
function buildSyntheticFmp4(
  timescale = 48_000,
  fragmentSampleTicks: number[][] = [
    [48_000, 48_000],
    [48_000, 96_000],
  ],
  mdatPayloadSize = 64,
): {
  bytes: Uint8Array
  initLength: number
  fragments: Array<{ offset: number; length: number; durationSeconds: number }>
} {
  const ftyp = makeBox(
    'ftyp',
    Buffer.from('iso6\x00\x00\x02\x00iso6mp41', 'latin1'),
  )
  const mdia = makeBox('mdia', makeMdhd(timescale))
  const trak = makeBox('trak', mdia)
  const moov = makeBox('moov', trak)
  const initLength = ftyp.byteLength + moov.byteLength

  const parts: Uint8Array[] = [ftyp, moov]
  const fragments: Array<{
    offset: number
    length: number
    durationSeconds: number
  }> = []
  let cursor = initLength

  for (let i = 0; i < fragmentSampleTicks.length; i++) {
    const ticks = fragmentSampleTicks[i]!
    const traf = makeBox('traf', concatBytes(makeTfhd(0), makeTrun(ticks)))
    const moof = makeBox('moof', traf)
    const mdatData = new Uint8Array(mdatPayloadSize).fill(i + 1)
    const mdat = makeBox('mdat', mdatData)
    const length = moof.byteLength + mdat.byteLength
    const totalTicks = ticks.reduce((sum, t) => sum + t, 0)
    fragments.push({
      offset: cursor,
      length,
      durationSeconds: totalTicks / timescale,
    })
    parts.push(moof, mdat)
    cursor += length
  }

  return {
    bytes: concatBytes(...parts),
    initLength,
    fragments,
  }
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

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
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
  await database.db.delete(cinemaAudioTracks)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(cinemaMovies)
})

afterAll(async () => {
  gw.stop()
  await database.close()
})

describe('Cinema HLS playlists', () => {
  it('serves HMAC-signed master, video, and audio playlists with byte ranges backed by Gateway', async () => {
    const progressiveMp4 = buildSyntheticFmp4(48_000, [[48_000]], 32)
    const videoFmp4 = buildSyntheticFmp4(48_000, [[96_000], [144_000]], 128)
    const enAudioFmp4 = buildSyntheticFmp4(48_000, [[96_000], [96_000]], 64)
    const frAudioFmp4 = buildSyntheticFmp4(48_000, [[96_000], [96_000]], 64)

    const progressiveObjId = await uploadToGateway(
      progressiveMp4.bytes,
      'movie.mp4',
    )
    const hlsVideoObjId = await uploadToGateway(
      videoFmp4.bytes,
      'movie.video.mp4',
    )
    const enObjId = await uploadToGateway(enAudioFmp4.bytes, 'audio-en.mp4')
    const frObjId = await uploadToGateway(frAudioFmp4.bytes, 'audio-fr.mp4')

    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({ tmdbId: 99001, title: 'HLS Movie' })
      .returning()
    const [mediaFile] = await database.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: progressiveObjId,
        filename: 'movie.mp4',
        movieId: movie!.id,
        container: 'mp4',
      })
      .returning()
    await database.db
      .insert(cinemaVideoVariants)
      .values({ mediaFileId: mediaFile!.id, objectId: hlsVideoObjId })

    const [enTrack, frTrack] = await database.db
      .insert(cinemaAudioTracks)
      .values([
        {
          mediaFileId: mediaFile!.id,
          streamIndex: 0,
          language: 'en',
          label: 'English "Main"',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: enObjId,
        },
        {
          mediaFileId: mediaFile!.id,
          streamIndex: 1,
          language: 'fr',
          // Same label and a second default flag, to check NAME stays unique and only one DEFAULT=YES is emitted.
          label: 'English Main',
          codec: 'aac',
          channels: 2,
          isDefault: true,
          objectId: frObjId,
        },
        {
          mediaFileId: mediaFile!.id,
          streamIndex: 2,
          language: 'es',
          label: 'Spanish No Rendition',
          codec: 'ac3',
          channels: 6,
          isDefault: false,
          objectId: null,
        },
      ])
      .returning()

    const signMaster = createHlsUrlSigner(ctx)
    const masterSigned = signMaster(mediaFile!.id)
    const masterUrl = new URL(masterSigned.url)

    const masterRes = await app.request(
      `${masterUrl.pathname}${masterUrl.search}`,
    )
    expect(masterRes.status).toBe(200)
    expect(masterRes.headers.get('content-type')).toBe(HLS_MIME_TYPE)
    expect(masterRes.headers.get('cache-control')).toBe('no-store')

    const masterBody = await masterRes.text()
    expect(masterBody).toContain('#EXTM3U')
    expect(masterBody).toContain('#EXT-X-VERSION:7')
    expect(masterBody).toContain(
      'NAME="English (Stereo)",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES',
    )
    expect(masterBody).toContain(
      'NAME="French (Stereo)",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=YES',
    )
    expect(masterBody).not.toContain('Spanish No Rendition')
    expect(masterBody).toContain(
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,AUDIO="audio"',
    )

    // Extract and fetch the signed video playlist URL from the master playlist.
    const videoLine = masterBody
      .split('\n')
      .find((line) => line.includes(`/${mediaFile!.id}/video.m3u8`))
    expect(videoLine).toBeTruthy()
    const videoUrl = new URL(videoLine!)
    const videoRes = await app.request(`${videoUrl.pathname}${videoUrl.search}`)
    expect(videoRes.status).toBe(200)
    expect(videoRes.headers.get('content-type')).toBe(HLS_MIME_TYPE)

    const videoBody = await videoRes.text()
    expect(videoBody).toContain('#EXT-X-TARGETDURATION:3')
    expect(videoBody).toContain('#EXT-X-PLAYLIST-TYPE:VOD')
    expect(videoBody).toContain(`BYTERANGE="${videoFmp4.initLength}@0"`)
    expect(videoBody).toContain('#EXTINF:2.000000,')
    expect(videoBody).toContain(
      `#EXT-X-BYTERANGE:${videoFmp4.fragments[0]!.length}@${videoFmp4.fragments[0]!.offset}`,
    )
    expect(videoBody).toContain('#EXTINF:3.000000,')
    expect(videoBody).toContain(
      `#EXT-X-BYTERANGE:${videoFmp4.fragments[1]!.length}@${videoFmp4.fragments[1]!.offset}`,
    )
    expect(videoBody).toContain('#EXT-X-ENDLIST')

    // Verify the Gateway stream URL inside the video playlist points at the video variant and serves the exact init byte range.
    const mapMatch = videoBody.match(
      /#EXT-X-MAP:URI="([^"]+)",BYTERANGE="(\d+)@(\d+)"/,
    )
    expect(mapMatch).toBeTruthy()
    const [, gatewayStreamUrl, initLen, initOffset] = mapMatch!
    expect(gatewayStreamUrl).toContain(hlsVideoObjId)
    expect(gatewayStreamUrl).not.toContain(progressiveObjId)
    const initRangeRes = await fetch(gatewayStreamUrl!, {
      headers: {
        Range: `bytes=${initOffset}-${Number(initOffset) + Number(initLen) - 1}`,
      },
    })
    expect(initRangeRes.status).toBe(206)
    expect(new Uint8Array(await initRangeRes.arrayBuffer())).toEqual(
      videoFmp4.bytes.subarray(0, videoFmp4.initLength),
    )

    // Extract and fetch the French audio rendition playlist.
    const frMatch = masterBody.match(
      new RegExp(
        `URI="([^"]*/${mediaFile!.id}/audio/${frTrack!.id}\\.m3u8[^"]*)"`,
      ),
    )
    expect(frMatch).toBeTruthy()
    const frUrl = new URL(frMatch![1]!)
    const frRes = await app.request(`${frUrl.pathname}${frUrl.search}`)
    expect(frRes.status).toBe(200)
    const frBody = await frRes.text()
    expect(frBody).toContain(`BYTERANGE="${frAudioFmp4.initLength}@0"`)
    expect(frBody).toContain('#EXTINF:2.000000,')
    expect(frBody).toContain(
      `#EXT-X-BYTERANGE:${frAudioFmp4.fragments[0]!.length}@${frAudioFmp4.fragments[0]!.offset}`,
    )

    // Ensure enTrack is referenced too.
    expect(masterBody).toContain(`/${mediaFile!.id}/audio/${enTrack!.id}.m3u8`)
  })

  it('returns 401/403 for missing, tampered, cross-path, or expired HMAC signatures', async () => {
    let clockMs = 1_700_000_000_000
    const isolatedApp = new Hono()
    mountCinemaHlsRoutes(isolatedApp, ctx, { now: () => clockMs })

    const sign = createHlsUrlSigner(ctx, () => clockMs)
    const mediaFileId = randomUUID()
    const signed = new URL(sign(mediaFileId).url)
    const exp = signed.searchParams.get(HLS_EXPIRES_PARAM)!
    const sig = signed.searchParams.get(HLS_SIGNATURE_PARAM)!

    // Missing exp or sig -> 401
    expect((await isolatedApp.request(`${signed.pathname}`)).status).toBe(401)
    expect(
      (
        await isolatedApp.request(
          `${signed.pathname}?${HLS_EXPIRES_PARAM}=${exp}`,
        )
      ).status,
    ).toBe(401)
    expect(
      (
        await isolatedApp.request(
          `${signed.pathname}?${HLS_SIGNATURE_PARAM}=${sig}`,
        )
      ).status,
    ).toBe(401)

    // Non-numeric exp -> 403
    expect(
      (
        await isolatedApp.request(
          `${signed.pathname}?${HLS_EXPIRES_PARAM}=abc&${HLS_SIGNATURE_PARAM}=${sig}`,
        )
      ).status,
    ).toBe(403)

    // Tampered signature -> 403
    const badSig = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`
    expect(
      (
        await isolatedApp.request(
          `${signed.pathname}?${HLS_EXPIRES_PARAM}=${exp}&${HLS_SIGNATURE_PARAM}=${badSig}`,
        )
      ).status,
    ).toBe(403)

    // Tampered exp with original signature -> 403
    expect(
      (
        await isolatedApp.request(
          `${signed.pathname}?${HLS_EXPIRES_PARAM}=${Number(exp) + 100}&${HLS_SIGNATURE_PARAM}=${sig}`,
        )
      ).status,
    ).toBe(403)

    // Cross-path replay (master signature used on video.m3u8) -> 403
    expect(
      (
        await isolatedApp.request(
          `${CINEMA_HLS_PATH}/${mediaFileId}/video.m3u8${signed.search}`,
        )
      ).status,
    ).toBe(403)

    // Expired authentic signature -> 401
    clockMs += (READ_TICKET_TTL_SECONDS + 1) * 1000
    expect(
      (await isolatedApp.request(`${signed.pathname}${signed.search}`)).status,
    ).toBe(401)
  })

  it('returns 404 for unknown mediaFileId, missing audio track, or non-.m3u8 audio route', async () => {
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({ tmdbId: 99002, title: 'Missing Tracks' })
      .returning()
    const videoObjId = await uploadToGateway(
      buildSyntheticFmp4().bytes,
      'movie.mp4',
    )
    const [mediaFile] = await database.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: videoObjId,
        filename: 'movie.mp4',
        movieId: movie!.id,
        container: 'mp4',
      })
      .returning()

    const sign = createHlsUrlSigner(ctx)
    const missingUrl = new URL(sign(randomUUID()).url)
    expect(
      (await app.request(`${missingUrl.pathname}${missingUrl.search}`)).status,
    ).toBe(404)

    const badUuidUrl = new URL(sign('not-a-uuid').url)
    expect(
      (await app.request(`${badUuidUrl.pathname}${badUuidUrl.search}`)).status,
    ).toBe(404)

    // Non-.m3u8 audio track path returns 404 before signature check.
    expect(
      (
        await app.request(
          `${CINEMA_HLS_PATH}/${mediaFile!.id}/audio/${randomUUID()}.mp4`,
        )
      ).status,
    ).toBe(404)

    // Media file without a video variant returns 404 on master.m3u8 and video.m3u8.
    const noHlsMaster = new URL(sign(mediaFile!.id).url)
    expect(
      (await app.request(`${noHlsMaster.pathname}${noHlsMaster.search}`))
        .status,
    ).toBe(404)

    const exp = noHlsMaster.searchParams.get(HLS_EXPIRES_PARAM)!
    const videoApp = new Hono()
    mountCinemaHlsRoutes(videoApp, ctx)
    const [withHls] = await database.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: await uploadToGateway(buildSyntheticFmp4().bytes, 'm2.mp4'),
        filename: 'm2.mp4',
        container: 'mp4',
      })
      .returning()
    await database.db.insert(cinemaVideoVariants).values({
      mediaFileId: withHls!.id,
      objectId: await uploadToGateway(
        buildSyntheticFmp4().bytes,
        'm2.video.mp4',
      ),
    })
    const masterWithHls = new URL(sign(withHls!.id).url)
    const masterWithHlsBody = await (
      await videoApp.request(`${masterWithHls.pathname}${masterWithHls.search}`)
    ).text()
    const signedVideoUrl = new URL(
      masterWithHlsBody
        .split('\n')
        .find((line) => line.includes(`/${withHls!.id}/video.m3u8`))!,
    )
    await database.db
      .delete(cinemaVideoVariants)
      .where(eq(cinemaVideoVariants.mediaFileId, withHls!.id))
    expect(
      (
        await videoApp.request(
          `${signedVideoUrl.pathname}${signedVideoUrl.search}`,
        )
      ).status,
    ).toBe(404)
    expect(exp).toBeTruthy()
  })

  it('caches parsed fMP4 layouts in memory by object ID across repeat playlist fetches', async () => {
    const videoFmp4 = buildSyntheticFmp4(48_000, [[96_000], [96_000]], 128)
    const audioFmp4 = buildSyntheticFmp4(48_000, [[96_000], [96_000]], 64)
    const progressiveObjId = await uploadToGateway(
      buildSyntheticFmp4().bytes,
      'cached.mp4',
    )
    const hlsVideoObjId = await uploadToGateway(
      videoFmp4.bytes,
      'cached.video.mp4',
    )
    const audioObjId = await uploadToGateway(audioFmp4.bytes, 'cached.en.mp4')

    const [mediaFile] = await database.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: progressiveObjId,
        filename: 'cached.mp4',
        container: 'mp4',
      })
      .returning()
    await database.db
      .insert(cinemaVideoVariants)
      .values({ mediaFileId: mediaFile!.id, objectId: hlsVideoObjId })
    const [track] = await database.db
      .insert(cinemaAudioTracks)
      .values({
        mediaFileId: mediaFile!.id,
        streamIndex: 1,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
        objectId: audioObjId,
      })
      .returning()

    const byObject = new Map<string, Uint8Array>([
      [hlsVideoObjId, videoFmp4.bytes],
      [audioObjId, audioFmp4.bytes],
    ])
    const readsByObject = new Map<string, number>()
    const cachedApp = new Hono()
    mountCinemaHlsRoutes(cachedApp, ctx, {
      readRange: async (objectId, start, length) => {
        readsByObject.set(objectId, (readsByObject.get(objectId) ?? 0) + 1)
        return byObject.get(objectId)!.subarray(start, start + length)
      },
    })

    const masterUrl = new URL(createHlsUrlSigner(ctx)(mediaFile!.id).url)
    const masterBody = await (
      await cachedApp.request(`${masterUrl.pathname}${masterUrl.search}`)
    ).text()
    const videoUrl = new URL(
      masterBody
        .split('\n')
        .find((line) => line.includes(`/${mediaFile!.id}/video.m3u8`))!,
    )
    const audioMatch = masterBody.match(
      new RegExp(
        `URI="([^"]*/${mediaFile!.id}/audio/${track!.id}\\.m3u8[^"]*)"`,
      ),
    )
    const audioUrl = new URL(audioMatch![1]!)

    expect(
      (await cachedApp.request(`${videoUrl.pathname}${videoUrl.search}`))
        .status,
    ).toBe(200)
    const videoReadsAfterFirst = readsByObject.get(hlsVideoObjId) ?? 0
    expect(videoReadsAfterFirst).toBeGreaterThan(0)
    expect(
      (await cachedApp.request(`${videoUrl.pathname}${videoUrl.search}`))
        .status,
    ).toBe(200)
    expect(readsByObject.get(hlsVideoObjId)).toBe(videoReadsAfterFirst)

    expect(
      (await cachedApp.request(`${audioUrl.pathname}${audioUrl.search}`))
        .status,
    ).toBe(200)
    const audioReadsAfterFirst = readsByObject.get(audioObjId) ?? 0
    expect(audioReadsAfterFirst).toBeGreaterThan(0)
    expect(
      (await cachedApp.request(`${audioUrl.pathname}${audioUrl.search}`))
        .status,
    ).toBe(200)
    expect(readsByObject.get(audioObjId)).toBe(audioReadsAfterFirst)
  })

  it('parses fMP4 layout via bounded range requests for objects above inline threshold', async () => {
    // 260 KiB payload > 256 KiB inline threshold forces bounded range-probe path.
    const large = buildSyntheticFmp4(48_000, [[48_000], [96_000]], 132 * 1024)
    expect(large.bytes.byteLength).toBeGreaterThan(256 * 1024)

    const rangeCalls: Array<{ start: number; length: number }> = []
    const layout = await parseFmp4Layout(
      'obj-large',
      large.bytes.byteLength,
      async (_objectId, start, length) => {
        rangeCalls.push({ start, length })
        return large.bytes.subarray(start, start + length)
      },
    )

    expect(layout.initRange).toEqual({ offset: 0, length: large.initLength })
    expect(layout.segments).toEqual(large.fragments)
    // Verify large mdat payloads were probed (16 bytes), never downloaded in full.
    expect(rangeCalls.every((call) => call.length <= 1024)).toBe(true)
  })
})
