import { randomUUID } from 'node:crypto'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import {
  CinemaService,
  NoPlayableSourceErrorSchema,
  NoPlayableSourceReason,
  QualityTier,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  DOWNLOAD_PLAYLIST_TTL_SECONDS,
  SUPER_ADMIN_ROLE,
} from '#/auth/constants.js'
import { createHouseholdFor } from '#/auth/server-helpers.js'
import { createObjectLayout } from '#/data/cinema/object-layout/create-object-layout.js'
import { createTitleAudioIfNone } from '#/data/cinema/title-audio/create-title-audio.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaObjectLayouts,
  cinemaSeries,
  cinemaSubtitleTracks,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { iamHouseholds, iamObjectClaims } from '#/db/schemas/iam.js'
import type { StorageGateway } from '#/lib/storage-gateway.js'
import { HLS_EXPIRES_PARAM } from '#/routers/cinema/constants.js'
import { parseFmp4Layout } from '#/routers/cinema/hls-bmff.js'
import { mountCinemaHlsRoutes } from '#/routers/cinema/hls.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { videoLayout, VIDEOS } from '#test/support/cinema-videos.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import {
  aacFmp4,
  box,
  buildFmp4,
  bytes,
  colr,
  eac3Fmp4,
  h264Fmp4,
  moov,
  visualEntry,
  type SyntheticFmp4,
} from '#test/support/fmp4.js'
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { captureLogs } from '#test/support/logs.js'
import { iamClient } from '#test/support/rpc.js'
import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

// Spies on next-episode queueing, which needs enabled sources to leave any trace in the database.
const queueNextEpisodes = vi.hoisted(() => vi.fn(async () => []))
vi.mock('#/routers/cinema-sources/auto-queue.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queueNextEpisodes,
  // loadModules reads module from every router file, and this one registers nothing.
  module: undefined,
}))

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser
let alice: TestUser
let photosOnlyMember: TestUser
let homelessUser: TestUser
let nextTmdbId = 9000

const DAY_MS = 24 * 60 * 60 * 1000

const IPHONE = {
  videoCodecs: ['h264', 'hevc'],
  audioCodecs: ['aac', 'ac3', 'eac3', 'flac'],
  containers: ['mp4', 'mov', 'hls'],
  hdr: true,
  dolbyVision: true,
  maxQuality: QualityTier.QUALITY_TIER_4K,
}
const IPHONE_SDR = { ...IPHONE, hdr: false }
const IPHONE_WITH_AV1 = {
  ...IPHONE,
  videoCodecs: [...IPHONE.videoCodecs, 'av1'],
}

function cinemaClient(headers?: Headers): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      fetch: async (input, init) => app.request(new Request(input, init)),
      interceptors: [
        (next) => (req) => {
          headers?.forEach((value, key) => req.header.set(key, value))
          return next(req)
        },
      ],
    }),
  )
}

async function catchConnectError(
  promise: Promise<unknown>,
): Promise<ConnectError | null> {
  try {
    await promise
    return null
  } catch (err) {
    return ConnectError.from(err)
  }
}

function movieRef(movieId: string) {
  return { target: { case: 'movieId' as const, value: movieId } }
}

function episodeRef(episodeId: string) {
  return { target: { case: 'episodeId' as const, value: episodeId } }
}

function path(url: string): string {
  const parsed = new URL(url)
  return `${parsed.pathname}${parsed.search}`
}

function playlistLinks(body: string): string[] {
  return [...body.matchAll(/(http[^"\n]+\.m3u8\?[^"\n]+)/g)].map((m) => m[1]!)
}

// Reads the expiry out of a Gateway read ticket (v1.<base64url json>.<mac>) in a segment URL.
function ticketExpiry(segmentUrl: string): number {
  const ticket = new URL(segmentUrl).searchParams.get('token')!
  const body = ticket.split('.')[1]!
  return (
    JSON.parse(Buffer.from(body, 'base64url').toString()) as { exp: number }
  ).exp
}

/** A 1280x720 AV1 Main profile 8-bit video fMP4, codec av01.0.08M.08. */
function av1Fmp4(): SyntheticFmp4 {
  const av1C = box('av1C', bytes(0x81, 0x08, 0x00, 0x00))
  const entry = visualEntry('av01', 1280, 720, av1C, colr(1))
  return buildFmp4(moov('vide', 24_000, entry), 24_000, [
    { durations: [48_000], sizes: [4000] },
  ])
}

async function claim(objectId: string, bytes = 4096) {
  await database.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: BigInt(bytes) })
}

async function saveLayout(objectId: string, object: SyntheticFmp4) {
  await createObjectLayout(
    database.db,
    objectId,
    await parseFmp4Layout(objectId, object.bytes.byteLength, async (_o, s, n) =>
      object.bytes.subarray(s, s + n),
    ),
  )
}

async function insertMovie() {
  nextTmdbId += 1
  const [row] = await database.db
    .insert(cinemaMovies)
    .values({
      tmdbId: nextTmdbId,
      title: 'Arrival',
      releaseYear: 2016,
      originalLanguage: 'en',
    })
    .returning()
  return row!
}

async function insertEpisode() {
  nextTmdbId += 1
  const [series] = await database.db
    .insert(cinemaSeries)
    .values({
      tmdbId: nextTmdbId,
      title: 'Andor',
      firstAirYear: 2022,
      originalLanguage: 'en',
    })
    .returning()
  const episodes = await database.db
    .insert(cinemaEpisodes)
    .values(
      [1, 2].map((episodeNumber) => ({
        seriesId: series!.id,
        tmdbId: (nextTmdbId += 1),
        seasonNumber: 1,
        episodeNumber,
        title: `Episode ${episodeNumber}`,
      })),
    )
    .returning()
  return { series: series!, episodes }
}

// A stored media file for the target. With hls, it gets a video variant and one stored audio
// track whose layouts are saved unless the variant's video is given as a Gateway object, and
// mp4 false stores it with no MP4.
async function insertFile(
  target: { movieId?: string; episodeId?: string },
  hls?: { video?: SyntheticFmp4; videoObjectId?: string; mp4?: boolean },
) {
  const objectId = hls?.mp4 === false ? null : `obj-${randomUUID()}`
  if (objectId) {
    await claim(objectId)
  }
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({
      objectId,
      filename: 'title.mkv',
      container: 'mp4',
      movieId: target.movieId ?? null,
      episodeId: target.episodeId ?? null,
    })
    .returning()
  // A track kept inside the original only, which HLS cannot serve.
  await database.db.insert(cinemaAudioTracks).values({
    mediaFileId: file!.id,
    streamIndex: 2,
    language: 'de',
    label: 'German',
    codec: 'dts',
    channels: 6,
    isDefault: false,
    objectId: null,
  })
  if (!hls) {
    return file!
  }
  let videoId = hls.videoObjectId
  if (!videoId) {
    videoId = `obj-video-${randomUUID()}`
    await claim(videoId)
    await saveLayout(videoId, hls.video ?? h264Fmp4())
  }
  const audioId = `obj-audio-${randomUUID()}`
  await claim(audioId)
  await saveLayout(audioId, aacFmp4())
  await database.db
    .insert(cinemaVideoVariants)
    .values({ mediaFileId: file!.id, objectId: videoId })
  await database.db.insert(cinemaAudioTracks).values({
    mediaFileId: file!.id,
    streamIndex: 1,
    language: 'en',
    label: 'English',
    codec: 'aac',
    channels: 2,
    isDefault: true,
    objectId: audioId,
  })
  return file!
}

const AUDIO_BYTES = 400
const SUBTITLE_BYTES = 50
// What every download of insertCopies' titles stores beside its video.
const SHARED_BYTES = AUDIO_BYTES + SUBTITLE_BYTES

/**
 * A movie whose videos have the given sizes in bytes, the original first. It also has a surround
 * track with an AAC fallback, one active subtitle and one released subtitle.
 */
async function insertCopies(
  ...videos: Array<[name: keyof typeof VIDEOS, sizeBytes: number]>
) {
  const movie = await insertMovie()
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({ filename: 'title.mkv', container: 'mp4', movieId: movie.id })
    .returning()
  const videoIds: string[] = []
  for (const [name, sizeBytes] of videos) {
    const objectId = `obj-${name}-${randomUUID()}`
    await claim(objectId, sizeBytes)
    await createObjectLayout(
      database.db,
      objectId,
      videoLayout({ ...VIDEOS[name], sizeBytes }),
    )
    await createVideoVariant(database.db, file!.id, objectId)
    videoIds.push(objectId)
  }
  const stored = async (kind: string, bytes: number) => {
    const objectId = `obj-${kind}-${randomUUID()}`
    await claim(objectId, bytes)
    return objectId
  }
  const audioId = await stored('audio', AUDIO_BYTES)
  const fallbackId = await stored('fallback', 100)
  await saveLayout(audioId, eac3Fmp4())
  await saveLayout(fallbackId, aacFmp4())
  await database.db.insert(cinemaAudioTracks).values({
    mediaFileId: file!.id,
    streamIndex: 1,
    language: 'en',
    label: 'English',
    codec: 'eac3',
    channels: 6,
    isDefault: true,
    objectId: audioId,
    aacFallbackObjectId: fallbackId,
  })
  const releasedId = await stored('released-subtitle', 9000)
  for (const objectId of [
    await stored('subtitle', SUBTITLE_BYTES),
    releasedId,
  ]) {
    await database.db.insert(cinemaSubtitleTracks).values({
      mediaFileId: file!.id,
      objectId,
      language: 'en',
      label: 'English',
    })
  }
  await database.db
    .update(iamObjectClaims)
    .set({ releasedAt: new Date() })
    .where(eq(iamObjectClaims.objectId, releasedId))
  return { target: movieRef(movie.id), videoIds }
}

type Capabilities = typeof IPHONE

// Each option as its quality, video bytes and range, highest quality first.
async function listOptions(
  target: ReturnType<typeof movieRef>,
  capabilities: Capabilities,
) {
  const { options } = await cinemaClient(alice.headers).getDownloadOptions({
    target,
    capabilities,
  })
  return options.map(({ quality, sizeBytes, hdr }) => [
    quality,
    Number(sizeBytes) - SHARED_BYTES,
    hdr ? 'hdr' : 'sdr',
  ])
}

// The video objects the master of a download in this quality lists.
async function downloadedVideos(
  target: ReturnType<typeof movieRef>,
  capabilities: Capabilities,
  maxQuality: QualityTier,
) {
  const { master } = await cinemaClient(alice.headers).startDownload({
    target,
    capabilities: { ...capabilities, maxQuality },
  })
  const response = await app.request(path(master!.url))
  expect(response.status).toBe(200)
  const body = await response.text()
  const streams = body.matchAll(
    /#EXT-X-(?:STREAM-INF|I-FRAME-STREAM-INF):[^\n]*?\n?[^\n]*objects\/([^/]+)\//g,
  )
  return [...new Set([...streams].map((match) => match[1]))]
}

// Stores bytes in the running test Gateway and claims them, returning the object ID.
async function uploadToGateway(bytes: Uint8Array): Promise<string> {
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const upload = await sdk.prepareUpload(bytes)
  const { uploadTicket } = await iamClient(
    app,
    superAdmin.headers,
  ).prepareUpload({
    app: App.CINEMA,
    sizeBytes: BigInt(bytes.byteLength),
    sharedLibrary: true,
    manifestHash: upload.manifestHash,
  })
  const uploaded = await sdk.upload(upload, {
    namespace: Namespace.CINEMA,
    filename: 'video.mp4',
    mimeType: 'video/mp4',
    ticket: uploadTicket,
  })
  await claim(uploaded.id, bytes.byteLength)
  return uploaded.id
}

async function eventsFor(userId: string) {
  return database.db
    .select()
    .from(cinemaPlaybackEvents)
    .where(eq(cinemaPlaybackEvents.userId, userId))
}

// A Gateway that fails every call, to prove playlists came from saved layouts.
const noGateway = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error('unexpected Gateway call')
    },
  },
) as StorageGateway

beforeAll(async () => {
  database = await createTestDatabase()
  gw = await startTestGateway()
  ctx = createTestContext(database, {
    env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
  })
  app = createApp(ctx, await loadModules())

  superAdmin = await signUp(ctx, 'download-super@example.com')
  alice = await signUp(ctx, 'download-alice@example.com')
  photosOnlyMember = await signUp(ctx, 'download-photos@example.com')
  homelessUser = await signUp(ctx, 'download-homeless@example.com')
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, superAdmin.id))

  const cinemaHousehold = await createHouseholdFor(ctx, alice.id, 'Cinema Home')
  await database.db
    .insert(iamHouseholds)
    .values({ householdId: cinemaHousehold.id, enabledApps: ['cinema'] })
  const photosHousehold = await createHouseholdFor(
    ctx,
    photosOnlyMember.id,
    'Photos Only',
  )
  await database.db
    .insert(iamHouseholds)
    .values({ householdId: photosHousehold.id, enabledApps: ['photos'] })
}, 120_000)

beforeEach(async () => {
  queueNextEpisodes.mockClear()
  await database.db.delete(cinemaPlaybackEvents)
  await database.db.delete(cinemaObjectLayouts)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(cinemaEpisodes)
  await database.db.delete(cinemaSeries)
  await database.db.delete(cinemaMovies)
  await database.db.delete(iamObjectClaims)
})

afterAll(async () => {
  gw?.stop()
  await database?.drop()
})

describe('StartDownload', () => {
  it('refuses callers without Cinema access', async () => {
    const movie = await insertMovie()
    await insertFile({ movieId: movie.id }, {})
    const request = { target: movieRef(movie.id), capabilities: IPHONE }

    const cases: [Headers | undefined, Code][] = [
      [undefined, Code.Unauthenticated],
      [photosOnlyMember.headers, Code.PermissionDenied],
      [homelessUser.headers, Code.FailedPrecondition],
    ]
    for (const [headers, code] of cases) {
      const err = await catchConnectError(
        cinemaClient(headers).startDownload(request),
      )
      expect(err?.code).toBe(code)
    }
    expect(await database.db.select().from(cinemaPlaybackEvents)).toEqual([])
  })

  it('returns a 7-day master whose playlists and tickets still work 6 days later and expire with it', async () => {
    const movie = await insertMovie()
    const file = await insertFile({ movieId: movie.id }, {})

    const before = Date.now()
    const reply = await cinemaClient(alice.headers).startDownload({
      target: movieRef(movie.id),
      capabilities: IPHONE,
    })
    const expiresAt = timestampDate(reply.master!.expiresAt!).getTime()
    expect(expiresAt).toBeGreaterThanOrEqual(
      Math.floor(before / 1000) * 1000 + DOWNLOAD_PLAYLIST_TTL_SECONDS * 1000,
    )
    expect(expiresAt).toBeLessThanOrEqual(
      Date.now() + DOWNLOAD_PLAYLIST_TTL_SECONDS * 1000,
    )
    expect(reply.master?.mimeType).toBe('application/vnd.apple.mpegurl')
    expect(reply.mediaFileId).toBe(file.id)
    const masterExp = expiresAt / 1000

    const later = new Hono()
    let nowMs = Date.now() + 6 * DAY_MS
    mountCinemaHlsRoutes(
      later,
      { ...ctx, gateway: noGateway },
      { now: () => nowMs },
    )
    const masterResponse = await later.request(path(reply.master!.url))
    expect(masterResponse.status).toBe(200)
    const links = playlistLinks(await masterResponse.text())
    expect(links.length).toBeGreaterThanOrEqual(2)
    for (const link of links) {
      expect(new URL(link).searchParams.get(HLS_EXPIRES_PARAM)).toBe(
        String(masterExp),
      )
      const response = await later.request(path(link))
      expect(response.status).toBe(200)
      const segments = (await response.text())
        .split('\n')
        .filter((line) => line.startsWith('http'))
      expect(segments.length).toBeGreaterThan(0)
      for (const segment of segments) {
        expect(ticketExpiry(segment)).toBe(masterExp)
      }
    }

    nowMs = expiresAt + 1000
    expect((await later.request(path(reply.master!.url))).status).toBe(401)
  })

  it('returns the movie with its poster link, the stored audio tracks and the original language', async () => {
    const movie = await insertMovie()
    const posterId = `obj-poster-${randomUUID()}`
    await claim(posterId)
    await database.db
      .update(cinemaMovies)
      .set({ posterObjectId: posterId })
      .where(eq(cinemaMovies.id, movie.id))
    await insertFile({ movieId: movie.id }, {})

    const reply = await cinemaClient(alice.headers).startDownload({
      target: movieRef(movie.id),
      capabilities: IPHONE,
    })
    expect(reply.movie?.id).toBe(movie.id)
    expect(reply.movie?.title).toBe('Arrival')
    expect(reply.movie?.posterUrl).toContain(posterId)
    expect(reply.series).toBeUndefined()
    expect(reply.episode).toBeUndefined()
    // Only audio stored on its own reaches the download.
    expect(reply.audioTracks.map((track) => track.language)).toEqual(['en'])
    expect(reply.originalLanguage).toBe('en')
    expect(reply.mainAudioLanguage).toBe('')
  })

  it("returns the main audio saved for a movie or an episode's series", async () => {
    const movie = await insertMovie()
    const { series, episodes } = await insertEpisode()
    await insertFile({ movieId: movie.id }, {})
    await insertFile({ episodeId: episodes[0]!.id }, {})
    await createTitleAudioIfNone(
      database.db,
      { kind: 'movie', tmdbId: movie.tmdbId },
      'hi',
    )
    await createTitleAudioIfNone(
      database.db,
      { kind: 'series', tmdbId: series.tmdbId },
      'ja',
    )

    const client = cinemaClient(alice.headers)
    for (const [target, language] of [
      [movieRef(movie.id), 'hi'],
      [episodeRef(episodes[0]!.id), 'ja'],
    ] as const) {
      const reply = await client.startDownload({ target, capabilities: IPHONE })
      expect(reply.mainAudioLanguage).toBe(language)
    }
  })

  it('returns the series and episode, and writes one offline_download event', async () => {
    const { series, episodes } = await insertEpisode()
    const [first, second] = episodes
    const file = await insertFile({ episodeId: first!.id }, {})
    await insertFile({ episodeId: second!.id }, {})

    const reply = await cinemaClient(alice.headers).startDownload({
      target: episodeRef(first!.id),
      capabilities: IPHONE,
    })
    expect(reply.movie).toBeUndefined()
    expect(reply.series?.id).toBe(series.id)
    expect(reply.episode?.id).toBe(first!.id)

    // Unlike GetPlayback, a download never queues the next episode.
    expect(queueNextEpisodes).not.toHaveBeenCalled()
    await cinemaClient(alice.headers).getPlayback({
      target: episodeRef(first!.id),
      capabilities: IPHONE,
    })
    expect(queueNextEpisodes).toHaveBeenCalledTimes(1)

    const events = (await eventsFor(alice.id)).filter(
      (event) => event.kind === 'offline_download',
    )
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      episodeId: first!.id,
      movieId: null,
      mediaFileId: file.id,
      kind: 'offline_download',
    })
  })

  it('still starts the download when the event write fails', async () => {
    const movie = await insertMovie()
    await insertFile({ movieId: movie.id }, {})
    // A constraint no row can meet makes every insert fail without touching the router.
    await database.db.execute(
      sql`alter table cinema.playback_events add constraint reject_all check (false) not valid`,
    )
    const logs = captureLogs()
    try {
      const reply = await cinemaClient(alice.headers).startDownload({
        target: movieRef(movie.id),
        capabilities: IPHONE,
      })
      expect(reply.master?.url).toContain('master.m3u8')
      expect(logs.lines('error')).toHaveLength(1)
    } finally {
      logs.restore()
      await database.db.execute(
        sql`alter table cinema.playback_events drop constraint reject_all`,
      )
    }
  })

  it('starts a download for a file stored with no MP4', async () => {
    const movie = await insertMovie()
    const file = await insertFile({ movieId: movie.id }, { mp4: false })

    const reply = await cinemaClient(alice.headers).startDownload({
      target: movieRef(movie.id),
      capabilities: IPHONE,
    })
    expect(reply.mediaFileId).toBe(file.id)
    expect(reply.master?.mimeType).toBe('application/vnd.apple.mpegurl')
  })

  it('fails with FAILED_PRECONDITION for a title with no file or no HLS file', async () => {
    const fileless = await insertMovie()
    const mp4Only = await insertMovie()
    await insertFile({ movieId: mp4Only.id })
    const playable = await insertMovie()
    await insertFile({ movieId: playable.id }, {})
    const client = cinemaClient(alice.headers)

    const cases = [
      { target: movieRef(fileless.id), capabilities: IPHONE },
      { target: movieRef(mp4Only.id), capabilities: IPHONE },
      // A device that declares no HLS cannot take a download.
      {
        target: movieRef(playable.id),
        capabilities: { ...IPHONE, containers: ['mp4'] },
      },
    ]
    const failures = []
    for (const request of cases) {
      const err = await catchConnectError(client.startDownload(request))
      expect(err?.code).toBe(Code.FailedPrecondition)
      const details = err?.findDetails(NoPlayableSourceErrorSchema) ?? []
      expect(details).toHaveLength(1)
      failures.push([err?.rawMessage, details[0]?.reason])
    }
    expect(failures).toEqual([
      ['movie has no playable source', NoPlayableSourceReason.NO_FILE],
      ['movie has no HLS file', NoPlayableSourceReason.NOT_CONVERTED],
      ['device does not play HLS', NoPlayableSourceReason.UNSPECIFIED],
    ])
    expect(await eventsFor(alice.id)).toEqual([])
  })

  it('returns NotFound for a title never in the library', async () => {
    const err = await catchConnectError(
      cinemaClient(alice.headers).startDownload({
        target: movieRef(randomUUID()),
        capabilities: IPHONE,
      }),
    )
    expect(err?.code).toBe(Code.NotFound)
  })

  it('refuses an AV1 title for a device without AV1 and starts it for one with AV1', async () => {
    const movie = await insertMovie()
    await insertFile({ movieId: movie.id }, { video: av1Fmp4() })
    const client = cinemaClient(alice.headers)

    const err = await catchConnectError(
      client.startDownload({
        target: movieRef(movie.id),
        capabilities: IPHONE,
      }),
    )
    expect(err?.code).toBe(Code.FailedPrecondition)
    expect(err?.rawMessage).toBe('movie has no video this device plays')
    expect(err?.findDetails(NoPlayableSourceErrorSchema)).toHaveLength(1)
    expect(await eventsFor(alice.id)).toEqual([])

    const reply = await client.startDownload({
      target: movieRef(movie.id),
      capabilities: IPHONE_WITH_AV1,
    })
    expect(reply.master?.url).toContain('master.m3u8')
  })

  it('reads the codec from the Gateway when the variant has no saved layout', async () => {
    const videoObjectId = await uploadToGateway(h264Fmp4().bytes)
    const movie = await insertMovie()
    await insertFile({ movieId: movie.id }, { videoObjectId })

    const reply = await cinemaClient(alice.headers).startDownload({
      target: movieRef(movie.id),
      capabilities: IPHONE,
    })
    expect(reply.master?.url).toContain('master.m3u8')
  })

  it('refuses a variant whose layout cannot be read, and logs a Gateway failure', async () => {
    const missing = await insertMovie()
    const missingId = `obj-video-${randomUUID()}`
    await claim(missingId)
    await insertFile({ movieId: missing.id }, { videoObjectId: missingId })
    const outage = await insertMovie()
    const outageId = `obj-video-${randomUUID()}`
    await claim(outageId)
    await insertFile({ movieId: outage.id }, { videoObjectId: outageId })
    const client = cinemaClient(alice.headers)
    const stat = vi.spyOn(ctx.gateway, 'stat')
    const logs = captureLogs()
    try {
      for (const movie of [missing, outage]) {
        if (movie === outage) {
          stat.mockRejectedValueOnce(new Error('gateway down'))
        }
        const err = await catchConnectError(
          client.startDownload({
            target: movieRef(movie.id),
            capabilities: IPHONE,
          }),
        )
        expect(err?.code).toBe(Code.FailedPrecondition)
        expect(err?.rawMessage).toBe('movie has no video this device plays')
      }
      expect(logs.lines('error')).toHaveLength(1)
    } finally {
      stat.mockRestore()
      logs.restore()
    }
  })
})

describe('download quality', () => {
  const {
    QUALITY_TIER_4K: UHD,
    QUALITY_TIER_1080P: FHD,
    QUALITY_TIER_720P: HD,
    QUALITY_TIER_480P: SD,
  } = QualityTier

  it('lists each quality with the size of what its download stores, and the master lists only that file', async () => {
    const { target, videoIds } = await insertCopies(
      ['h264_1080p', 9000],
      ['h264_720p', 5000],
      ['h264_480p', 3000],
    )
    // The size counts the stored surround track and the active subtitle, not the AAC fallback.
    const { options } = await cinemaClient(alice.headers).getDownloadOptions({
      target,
      capabilities: IPHONE,
    })
    expect(options.map(({ sizeBytes }) => sizeBytes)).toEqual([
      9450n,
      5450n,
      3450n,
    ])
    expect(await listOptions(target, IPHONE)).toEqual([
      [FHD, 9000, 'sdr'],
      [HD, 5000, 'sdr'],
      [SD, 3000, 'sdr'],
    ])
    expect(await eventsFor(alice.id)).toEqual([])

    // A cap above the best quality gives the best one.
    for (const [cap, index] of [
      [UHD, 0],
      [FHD, 0],
      [HD, 1],
      [SD, 2],
    ] as const) {
      expect(await downloadedVideos(target, IPHONE, cap)).toEqual([
        videoIds[index],
      ])
    }
  })

  it('takes the smaller of a 4K original and its 4K copy', async () => {
    const { target, videoIds } = await insertCopies(
      ['hevc_4k_hdr_remux', 70_000],
      ['h264_1080p', 6000],
      ['hevc_4k_hdr', 20_000],
    )
    expect(await listOptions(target, IPHONE)).toEqual([
      [UHD, 20_000, 'hdr'],
      [FHD, 6000, 'sdr'],
    ])
    expect(await downloadedVideos(target, IPHONE, UHD)).toEqual([videoIds[2]])
  })

  it('takes the smaller of a 1080p HEVC original and its H.264 copy, whichever that is', async () => {
    for (const [original, copy, smaller] of [
      [4000, 6000, 0],
      [8000, 6000, 1],
    ] as const) {
      const { target, videoIds } = await insertCopies(
        ['hevc_1080p', original],
        ['h264_1080p', copy],
      )
      expect(await listOptions(target, IPHONE)).toEqual([
        [FHD, Math.min(original, copy), 'sdr'],
      ])
      expect(await downloadedVideos(target, IPHONE, FHD)).toEqual([
        videoIds[smaller],
      ])
    }
  })

  it('takes the HDR copy at 1080p and 720p on a device that shows HDR, and the H.264 copy on one that does not', async () => {
    const { target, videoIds } = await insertCopies(
      ['hevc_4k_hdr', 20_000],
      ['h264_1080p', 6000],
      ['h264_720p', 3000],
      ['h264_480p', 1500],
      ['hevc_1080p_hdr', 8000],
      ['hevc_720p_hdr', 4000],
    )
    expect(await listOptions(target, IPHONE)).toEqual([
      [UHD, 20_000, 'hdr'],
      [FHD, 8000, 'hdr'],
      [HD, 4000, 'hdr'],
      [SD, 1500, 'sdr'],
    ])
    expect(await downloadedVideos(target, IPHONE, FHD)).toEqual([videoIds[4]])
    expect(await downloadedVideos(target, IPHONE, HD)).toEqual([videoIds[5]])

    expect(await listOptions(target, IPHONE_SDR)).toEqual([
      [FHD, 6000, 'sdr'],
      [HD, 3000, 'sdr'],
      [SD, 1500, 'sdr'],
    ])
    expect(await downloadedVideos(target, IPHONE_SDR, FHD)).toEqual([
      videoIds[1],
    ])
    expect(await downloadedVideos(target, IPHONE_SDR, HD)).toEqual([
      videoIds[2],
    ])
  })

  it('takes a 1080p HDR original over its smaller H.264 copy only on a device that shows HDR', async () => {
    const { target, videoIds } = await insertCopies(
      ['hevc_1080p_hdr', 9000],
      ['h264_1080p', 6000],
    )
    expect(await listOptions(target, IPHONE)).toEqual([[FHD, 9000, 'hdr']])
    expect(await downloadedVideos(target, IPHONE, FHD)).toEqual([videoIds[0]])
    expect(await listOptions(target, IPHONE_SDR)).toEqual([[FHD, 6000, 'sdr']])
  })

  it('offers an HDR original on a standard-range screen when the title has nothing else', async () => {
    const { target, videoIds } = await insertCopies(['hevc_4k_hdr', 20_000])
    expect(await listOptions(target, IPHONE_SDR)).toEqual([
      [UHD, 20_000, 'hdr'],
    ])
    expect(await downloadedVideos(target, IPHONE_SDR, FHD)).toEqual([
      videoIds[0],
    ])
  })

  it('downloads the copy of a title whose original the device cannot play', async () => {
    const { target, videoIds } = await insertCopies(
      ['av1_4k_hdr', 15_000],
      ['h264_1080p', 6000],
    )
    expect(await listOptions(target, IPHONE)).toEqual([[FHD, 6000, 'sdr']])
    expect(await downloadedVideos(target, IPHONE, UHD)).toEqual([videoIds[1]])
  })

  it('takes the next quality down for one the title lacks, and the lowest when all are above it', async () => {
    const { target, videoIds } = await insertCopies(
      ['hevc_4k_hdr', 20_000],
      ['h264_720p', 3000],
    )
    expect(await downloadedVideos(target, IPHONE, FHD)).toEqual([videoIds[1]])
    expect(await downloadedVideos(target, IPHONE, SD)).toEqual([videoIds[1]])
  })

  it('refuses a download that names no quality, and lists options without one', async () => {
    const { target } = await insertCopies(['h264_1080p', 9000])
    const client = cinemaClient(alice.headers)
    const unset = {
      ...IPHONE,
      maxQuality: QualityTier.QUALITY_TIER_UNSPECIFIED,
    }
    for (const capabilities of [unset, undefined]) {
      const err = await catchConnectError(
        client.startDownload({ target, capabilities }),
      )
      expect(err?.code).toBe(Code.InvalidArgument)
    }
    expect(await eventsFor(alice.id)).toEqual([])
    expect(await listOptions(target, unset)).toHaveLength(1)
  })

  it('refuses options without Cinema access, for a missing title and for one the device cannot play', async () => {
    const { target } = await insertCopies(['av1_4k_hdr', 15_000])
    const cases: [Headers, ReturnType<typeof movieRef>, Code][] = [
      [photosOnlyMember.headers, target, Code.PermissionDenied],
      [alice.headers, movieRef(randomUUID()), Code.NotFound],
      [alice.headers, target, Code.FailedPrecondition],
    ]
    for (const [headers, title, code] of cases) {
      const err = await catchConnectError(
        cinemaClient(headers).getDownloadOptions({
          target: title,
          capabilities: IPHONE,
        }),
      )
      expect(err?.code).toBe(code)
      expect(err?.findDetails(NoPlayableSourceErrorSchema)).toHaveLength(
        code === Code.FailedPrecondition ? 1 : 0,
      )
    }
  })
})
