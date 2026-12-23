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
import { READ_TICKET_TTL_SECONDS, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createHouseholdFor } from '#/auth/server-helpers.js'
import { verifyTicket } from '#/auth/tickets.js'
import { createObjectLayout } from '#/data/cinema/object-layout/create-object-layout.js'
import { createVideoVariant } from '#/data/cinema/video-variant/create-video-variant.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaVideoVariants,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { iamHouseholds, iamObjectClaims } from '#/db/schemas/iam.js'
import { CINEMA_HLS_PATH, RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { videoLayout, VIDEOS } from '#test/support/cinema-videos.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { captureLogs } from '#test/support/logs.js'
import { iamClient } from '#test/support/rpc.js'
import { eq, sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser
let householdSuperAdmin: TestUser
let alice: TestUser
let bob: TestUser
let photosOnlyMember: TestUser
let homelessUser: TestUser
let nextTmdbId = 8000

function cinemaClient(
  headers?: Headers,
  options: { useHttpGet?: boolean } = {},
): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      useHttpGet: options.useHttpGet ?? false,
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

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  const err = await catchConnectError(promise)
  return err ? err.code : 'ok'
}

function uniqueTmdbId(): number {
  nextTmdbId += 1
  return nextTmdbId
}

function movieRef(movieId: string) {
  return { target: { case: 'movieId' as const, value: movieId } }
}

function episodeRef(episodeId: string) {
  return { target: { case: 'episodeId' as const, value: episodeId } }
}

// Builds a synthetic ISO BMFF payload with a valid ftyp header and deterministic trailing bytes
// so byte-range assertions check exact offsets across the stored object.
function mediaBytes(
  majorBrand: string,
  compatibleBrands: string[],
  totalSize: number,
): Uint8Array {
  const boxSize = 16 + compatibleBrands.length * 4
  const buf = new Uint8Array(Math.max(totalSize, boxSize))
  const view = new DataView(buf.buffer)
  view.setUint32(0, boxSize, false)
  buf.set(Buffer.from('ftyp', 'ascii'), 4)
  buf.set(Buffer.from(majorBrand, 'ascii'), 8)
  compatibleBrands.forEach((brand, index) => {
    buf.set(Buffer.from(brand, 'ascii'), 16 + index * 4)
  })
  for (let i = boxSize; i < buf.length; i++) {
    buf[i] = (i * 31 + 17) & 0xff
  }
  return buf
}

async function insertMovie(
  overrides: Partial<typeof cinemaMovies.$inferInsert> = {},
) {
  const [row] = await database.db
    .insert(cinemaMovies)
    .values({
      tmdbId: uniqueTmdbId(),
      title: 'Arrival',
      releaseYear: 2016,
      runtimeMinutes: 116,
      ...overrides,
    })
    .returning()
  return row!
}

async function insertEpisode(
  overrides: Partial<typeof cinemaEpisodes.$inferInsert> = {},
) {
  const [series] = await database.db
    .insert(cinemaSeries)
    .values({
      tmdbId: uniqueTmdbId(),
      title: 'Andor',
      firstAirYear: 2022,
    })
    .returning()
  const [episode] = await database.db
    .insert(cinemaEpisodes)
    .values({
      seriesId: series!.id,
      tmdbId: uniqueTmdbId(),
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Kassa',
      runtimeMinutes: 42,
      ...overrides,
    })
    .returning()
  return { series: series!, episode: episode! }
}

// Uploads real bytes through the shared-library upload flow into the running Go Gateway,
// registers the file with AddMediaFile, and links it to a movie or episode.
async function uploadMatchedFile(options: {
  bytes: Uint8Array
  filename: string
  mimeType: string
  movieId?: string
  episodeId?: string
}) {
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const upload = await sdk.prepareUpload(options.bytes)
  const { reservationId, uploadTicket } = await iamClient(
    app,
    superAdmin.headers,
  ).prepareUpload({
    app: App.CINEMA,
    sizeBytes: BigInt(options.bytes.byteLength),
    sharedLibrary: true,
    manifestHash: upload.manifestHash,
  })
  const uploaded = await sdk.upload(upload, {
    namespace: Namespace.CINEMA,
    filename: options.filename,
    mimeType: options.mimeType,
    ticket: uploadTicket,
  })
  const { file } = await cinemaClient(superAdmin.headers).addMediaFile({
    reservationId,
    objectId: uploaded.id,
  })
  await database.db
    .update(cinemaMediaFiles)
    .set({
      movieId: options.movieId ?? null,
      episodeId: options.episodeId ?? null,
    })
    .where(eq(cinemaMediaFiles.id, file!.id))
  return { file: file!, objectId: uploaded.id }
}

async function attachClaimedFile(options: {
  movieId?: string
  episodeId?: string
  filename?: string
  container?: 'mp4' | 'mov'
  sizeBytes?: bigint
  releasedAt?: Date | null
  hlsVideoObjectId?: string | null
  // False for a file stored only as HLS pieces.
  mp4?: boolean
}) {
  const objectId = options.mp4 === false ? null : `obj-${randomUUID()}`
  if (objectId) {
    await database.db.insert(iamObjectClaims).values({
      objectId,
      app: 'cinema',
      bytes: options.sizeBytes ?? 4096n,
      releasedAt: options.releasedAt ?? null,
    })
  }
  if (options.hlsVideoObjectId) {
    await database.db.insert(iamObjectClaims).values({
      objectId: options.hlsVideoObjectId,
      app: 'cinema',
      bytes: options.sizeBytes ?? 4096n,
      releasedAt: objectId ? null : (options.releasedAt ?? null),
    })
  }
  const [row] = await database.db
    .insert(cinemaMediaFiles)
    .values({
      objectId,
      filename: options.filename ?? 'movie.mp4',
      movieId: options.movieId ?? null,
      episodeId: options.episodeId ?? null,
      container: options.container ?? 'mp4',
    })
    .returning()
  if (options.hlsVideoObjectId) {
    await database.db
      .insert(cinemaVideoVariants)
      .values({ mediaFileId: row!.id, objectId: options.hlsVideoObjectId })
  }
  return row!
}

beforeAll(async () => {
  database = await createTestDatabase()
  gw = await startTestGateway()
  ctx = createTestContext(database, {
    env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
  })
  app = createApp(ctx, await loadModules())

  superAdmin = await signUp(ctx, 'super@example.com')
  householdSuperAdmin = await signUp(ctx, 'hh-super@example.com')
  alice = await signUp(ctx, 'alice@example.com')
  bob = await signUp(ctx, 'bob@example.com')
  photosOnlyMember = await signUp(ctx, 'photos@example.com')
  homelessUser = await signUp(ctx, 'homeless@example.com')

  for (const admin of [superAdmin, householdSuperAdmin]) {
    await database.db
      .update(user)
      .set({ role: SUPER_ADMIN_ROLE })
      .where(eq(user.id, admin.id))
  }

  const cinemaHousehold = await createHouseholdFor(ctx, alice.id, 'Cinema Home')
  await database.db.insert(iamHouseholds).values({
    householdId: cinemaHousehold.id,
    enabledApps: ['cinema'],
  })
  await ctx.auth.api.addMember({
    body: {
      userId: bob.id,
      organizationId: cinemaHousehold.id,
      role: 'member',
    },
  })

  const photosHousehold = await createHouseholdFor(
    ctx,
    photosOnlyMember.id,
    'Photos Only',
  )
  await database.db.insert(iamHouseholds).values({
    householdId: photosHousehold.id,
    enabledApps: ['photos'],
  })
  await ctx.auth.api.addMember({
    body: {
      userId: householdSuperAdmin.id,
      organizationId: photosHousehold.id,
      role: 'member',
    },
  })
}, 120_000)

beforeEach(async () => {
  await database.db.delete(cinemaPlaybackEvents)
  await database.db.delete(cinemaWatchProgress)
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

describe('Cinema access guard', () => {
  const calls: [
    string,
    (c: Client<typeof CinemaService>, movieId: string) => Promise<unknown>,
  ][] = [
    ['GetPlayback', (c, id) => c.getPlayback({ target: movieRef(id) })],
    ['GetPlaybackFile', (c, id) => c.getPlaybackFile({ target: movieRef(id) })],
  ]

  it.each(calls)('%s rejects unauthenticated callers', async (_name, call) => {
    const movie = await insertMovie()
    await attachClaimedFile({ movieId: movie.id })
    expect(await codeOf(call(cinemaClient(), movie.id))).toBe(
      Code.Unauthenticated,
    )
  })

  it.each(calls)(
    '%s refuses a household without Cinema turned on',
    async (_name, call) => {
      const movie = await insertMovie()
      await attachClaimedFile({ movieId: movie.id })
      expect(
        await codeOf(call(cinemaClient(photosOnlyMember.headers), movie.id)),
      ).toBe(Code.PermissionDenied)
    },
  )

  it.each(calls)(
    '%s refuses a regular user with no household',
    async (_name, call) => {
      const movie = await insertMovie()
      await attachClaimedFile({ movieId: movie.id })
      expect(
        await codeOf(call(cinemaClient(homelessUser.headers), movie.id)),
      ).toBe(Code.FailedPrecondition)
    },
  )

  it('allows household members with Cinema and Super-Admins with or without a Cinema household', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({
      movieId: movie.id,
      filename: 'Arrival.mp4',
      sizeBytes: 2048n,
    })

    for (const caller of [bob, superAdmin, householdSuperAdmin]) {
      const client = cinemaClient(caller.headers)
      const playback = await client.getPlayback({ target: movieRef(movie.id) })
      expect(playback.sources).toHaveLength(1)
    }
  })
})

describe('target validation and missing files', () => {
  it('rejects unset, empty, or malformed targets with InvalidArgument', async () => {
    const client = cinemaClient(alice.headers)
    const badTargets = [
      undefined,
      { target: { case: undefined } },
      movieRef(''),
      movieRef('   '),
      movieRef('not-a-uuid'),
      episodeRef(''),
      episodeRef('not-a-uuid'),
    ]

    for (const target of badTargets) {
      expect(await codeOf(client.getPlayback({ target }))).toBe(
        Code.InvalidArgument,
      )
    }
  })

  it('returns NotFound when the requested movie or episode does not exist', async () => {
    const client = cinemaClient(alice.headers)
    for (const target of [movieRef(randomUUID()), episodeRef(randomUUID())]) {
      const playbackErr = await catchConnectError(
        client.getPlayback({ target }),
      )
      expect(playbackErr?.code).toBe(Code.NotFound)
      expect(playbackErr?.findDetails(NoPlayableSourceErrorSchema)).toEqual([])
    }
  })

  it('fails GetPlayback with FAILED_PRECONDITION and NoPlayableSourceError when a title has no files', async () => {
    const movie = await insertMovie({ title: 'No File Movie' })
    const { episode } = await insertEpisode({ title: 'No File Episode' })
    const client = cinemaClient(alice.headers)

    const movieErr = await catchConnectError(
      client.getPlayback({ target: movieRef(movie.id) }),
    )
    expect(movieErr?.code).toBe(Code.FailedPrecondition)
    const [movieDetail] = movieErr!.findDetails(NoPlayableSourceErrorSchema)
    expect(movieDetail?.target?.target).toEqual({
      case: 'movieId',
      value: movie.id,
    })

    const epErr = await catchConnectError(
      client.getPlayback({ target: episodeRef(episode.id) }),
    )
    expect(epErr?.code).toBe(Code.FailedPrecondition)
    const [epDetail] = epErr!.findDetails(NoPlayableSourceErrorSchema)
    expect(epDetail?.target?.target).toEqual({
      case: 'episodeId',
      value: episode.id,
    })
  })

  it('treats a file whose object claim was released as unavailable', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({
      movieId: movie.id,
      releasedAt: new Date(),
    })
    const client = cinemaClient(alice.headers)

    const err = await catchConnectError(
      client.getPlayback({ target: movieRef(movie.id) }),
    )
    expect(err?.code).toBe(Code.FailedPrecondition)
    const [detail] = err!.findDetails(NoPlayableSourceErrorSchema)
    expect(detail?.target?.target).toEqual({
      case: 'movieId',
      value: movie.id,
    })
  })
})

describe('GetPlayback against a running Gateway', () => {
  it('streams MP4 movies with byte-range requests', async () => {
    const movie = await insertMovie({ title: 'Arrival' })
    const payload = mediaBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'], 16_384)
    const { objectId } = await uploadMatchedFile({
      bytes: payload,
      filename: 'Arrival (2016).mp4',
      mimeType: 'video/mp4',
      movieId: movie.id,
    })

    const client = cinemaClient(alice.headers)
    const playback = await client.getPlayback({ target: movieRef(movie.id) })
    expect(playback.resumePositionMs).toBe(0n)
    expect(playback.durationMs).toBe(0n)
    expect(playback.sources).toHaveLength(1)

    const source = playback.sources[0]!
    expect(source.mimeType).toBe('video/mp4')
    expect(source.expiresAt).toBeDefined()

    const streamParsed = new URL(source.url)
    expect(streamParsed.origin).toBe(gw.baseUrl)
    expect(streamParsed.pathname).toBe(`/v1/stream/${objectId}`)
    expect(streamParsed.searchParams.get('download')).toBeNull()
    const streamToken = streamParsed.searchParams.get('token')
    expect(streamToken).toBeTruthy()
    const streamClaims = verifyTicket(ctx.config.ticketSecret, streamToken!)
    expect(streamClaims).toMatchObject({ kind: 'rd', objectId })
    expect(timestampDate(source.expiresAt!).getTime()).toBe(
      streamClaims.exp * 1000,
    )

    // Unauthenticated stream request without the signed token is rejected by the Gateway.
    const unauthRes = await fetch(`${gw.baseUrl}/v1/stream/${objectId}`)
    expect(unauthRes.status).toBe(401)

    // Leading, middle, and suffix byte-range requests return HTTP 206 with exact bytes.
    const headRes = await fetch(source.url, {
      headers: { Range: 'bytes=0-1023' },
    })
    expect(headRes.status).toBe(206)
    expect(headRes.headers.get('accept-ranges')).toBe('bytes')
    expect(headRes.headers.get('content-type')).toBe('video/mp4')
    expect(headRes.headers.get('content-range')).toBe(
      `bytes 0-1023/${payload.byteLength}`,
    )
    expect(headRes.headers.get('content-length')).toBe('1024')
    expect(headRes.headers.get('content-disposition')).toBeNull()
    expect(new Uint8Array(await headRes.arrayBuffer())).toEqual(
      payload.subarray(0, 1024),
    )

    const midRes = await fetch(source.url, {
      headers: { Range: 'bytes=4096-8191' },
    })
    expect(midRes.status).toBe(206)
    expect(midRes.headers.get('content-range')).toBe(
      `bytes 4096-8191/${payload.byteLength}`,
    )
    expect(new Uint8Array(await midRes.arrayBuffer())).toEqual(
      payload.subarray(4096, 8192),
    )

    const tailRes = await fetch(source.url, {
      headers: { Range: 'bytes=-512' },
    })
    expect(tailRes.status).toBe(206)
    expect(tailRes.headers.get('content-range')).toBe(
      `bytes ${payload.byteLength - 512}-${payload.byteLength - 1}/${payload.byteLength}`,
    )
    expect(new Uint8Array(await tailRes.arrayBuffer())).toEqual(
      payload.subarray(payload.byteLength - 512),
    )
  })

  it('serves QuickTime MOV episodes, ignores v1 PlaybackCapabilities, and supports HTTP GET', async () => {
    const { episode } = await insertEpisode({ title: 'Kassa' })
    const payload = mediaBytes('qt  ', ['qt  '], 8_192)
    await uploadMatchedFile({
      bytes: payload,
      filename: 'Andor.S01E01.mov',
      mimeType: 'video/quicktime',
      episodeId: episode.id,
    })

    const getClient = cinemaClient(alice.headers, { useHttpGet: true })
    const playback = await getClient.getPlayback({
      target: episodeRef(episode.id),
      capabilities: {
        videoCodecs: ['av1'],
        audioCodecs: ['opus'],
        containers: ['hls'],
        maxHeight: 720,
      },
    })
    expect(playback.sources).toHaveLength(1)
    expect(playback.sources[0]!.mimeType).toBe('video/quicktime')

    const rangeRes = await fetch(playback.sources[0]!.url, {
      headers: { Range: 'bytes=100-299' },
    })
    expect(rangeRes.status).toBe(206)
    expect(rangeRes.headers.get('content-type')).toBe('video/quicktime')
    expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(
      payload.subarray(100, 300),
    )
  })
})

describe('resume position and duration', () => {
  it('returns saved resume position when in progress, zero when fresh or finished, and isolates per user', async () => {
    const movie = await insertMovie({ title: 'Interstellar' })
    await attachClaimedFile({ movieId: movie.id })

    const aliceClient = cinemaClient(alice.headers)
    const bobClient = cinemaClient(bob.headers)
    const target = movieRef(movie.id)

    // Starting fresh: zero resume position and unknown duration.
    const fresh = await aliceClient.getPlayback({ target })
    expect(fresh.resumePositionMs).toBe(0n)
    expect(fresh.durationMs).toBe(0n)

    // In progress below 95 percent: resumes at the saved position.
    await aliceClient.reportProgress({
      target,
      positionMs: 1_234_567n,
      durationMs: 10_140_000n,
    })
    const mid = await aliceClient.getPlayback({ target })
    expect(mid.resumePositionMs).toBe(1_234_567n)
    expect(mid.durationMs).toBe(10_140_000n)

    // Bob has independent progress and still starts from zero.
    const bobFresh = await bobClient.getPlayback({ target })
    expect(bobFresh.resumePositionMs).toBe(0n)
    expect(bobFresh.durationMs).toBe(0n)

    // Reaching 95 percent marks finished: resume resets to zero while duration stays known.
    await aliceClient.reportProgress({
      target,
      positionMs: 9_800_000n,
      durationMs: 10_140_000n,
    })
    const finished = await aliceClient.getPlayback({ target })
    expect(finished.resumePositionMs).toBe(0n)
    expect(finished.durationMs).toBe(10_140_000n)

    // Manually marking unwatched keeps duration and starts from zero.
    await aliceClient.setWatched({ target, watched: false })
    const unwatched = await aliceClient.getPlayback({ target })
    expect(unwatched.resumePositionMs).toBe(0n)
    expect(unwatched.durationMs).toBe(10_140_000n)

    // Manually marking watched also resumes from zero while keeping duration.
    await aliceClient.reportProgress({
      target,
      positionMs: 500_000n,
      durationMs: 10_140_000n,
    })
    await aliceClient.setWatched({ target, watched: true })
    const manuallyWatched = await aliceClient.getPlayback({ target })
    expect(manuallyWatched.resumePositionMs).toBe(0n)
    expect(manuallyWatched.durationMs).toBe(10_140_000n)
  })

  it('returns saved resume position and duration for episodes', async () => {
    const { episode } = await insertEpisode({ title: 'Aldhani' })
    await attachClaimedFile({
      episodeId: episode.id,
      filename: 'Andor.S01E04.mp4',
    })

    const aliceClient = cinemaClient(alice.headers)
    const target = episodeRef(episode.id)

    await aliceClient.reportProgress({
      target,
      positionMs: 600_000n,
      durationMs: 2_800_000n,
    })
    const mid = await aliceClient.getPlayback({ target })
    expect(mid.resumePositionMs).toBe(600_000n)
    expect(mid.durationMs).toBe(2_800_000n)

    await aliceClient.reportProgress({
      target,
      positionMs: 2_700_000n,
      durationMs: 2_800_000n,
    })
    const finished = await aliceClient.getPlayback({ target })
    expect(finished.resumePositionMs).toBe(0n)
    expect(finished.durationMs).toBe(2_800_000n)
  })

  it('describes the movie being played', async () => {
    const movie = await insertMovie({ title: 'Dune' })
    await attachClaimedFile({ movieId: movie.id })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(playback.movie?.id).toBe(movie.id)
    expect(playback.movie?.title).toBe('Dune')
    expect(playback.series).toBeUndefined()
    expect(playback.episode).toBeUndefined()
    expect(playback.nextEpisode).toBeUndefined()
  })

  it('returns the stored original language of a movie', async () => {
    const movie = await insertMovie({ originalLanguage: 'ja' })
    await attachClaimedFile({ movieId: movie.id })
    const lookup = vi.spyOn(ctx.tmdb!, 'getMovieOriginalLanguage')

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(playback.originalLanguage).toBe('ja')
    expect(lookup).not.toHaveBeenCalled()
    lookup.mockRestore()
  })

  it('looks up and keeps the original language of an older series once', async () => {
    const { series, episode } = await insertEpisode()
    await attachClaimedFile({ episodeId: episode.id })
    const lookup = vi
      .spyOn(ctx.tmdb!, 'getSeriesOriginalLanguage')
      .mockResolvedValue('ko')
    const client = cinemaClient(alice.headers)

    const first = await client.getPlayback({ target: episodeRef(episode.id) })
    const second = await client.getPlayback({ target: episodeRef(episode.id) })
    expect(first.originalLanguage).toBe('ko')
    expect(second.originalLanguage).toBe('ko')
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith(series.tmdbId)
    lookup.mockRestore()
  })

  it('plays with no original language when TMDB fails', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({ movieId: movie.id })
    const lookup = vi
      .spyOn(ctx.tmdb!, 'getMovieOriginalLanguage')
      .mockRejectedValue(new Error('down'))
    const logs = captureLogs()

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })
    expect(playback.originalLanguage).toBe('')
    expect(playback.sources).toHaveLength(1)
    lookup.mockRestore()
    logs.restore()
  })

  it('describes the episode, its series, and the next playable episode', async () => {
    const { series, episode: first } = await insertEpisode({ title: 'Kassa' })
    const addEpisode = async (
      seasonNumber: number,
      episodeNumber: number,
      title: string,
    ) => {
      const [row] = await database.db
        .insert(cinemaEpisodes)
        .values({
          seriesId: series.id,
          tmdbId: uniqueTmdbId(),
          seasonNumber,
          episodeNumber,
          title,
        })
        .returning()
      return row!
    }
    const second = await addEpisode(1, 2, 'That Would Be Me')
    const unplayable = await addEpisode(1, 3, 'Reckoning')
    const seasonTwo = await addEpisode(2, 1, 'One Year Later')
    for (const ep of [first, second, seasonTwo]) {
      await attachClaimedFile({ episodeId: ep.id })
    }
    const client = cinemaClient(alice.headers)

    const playing = await client.getPlayback({ target: episodeRef(second.id) })
    expect(playing.movie).toBeUndefined()
    expect(playing.series?.title).toBe('Andor')
    expect(playing.episode?.id).toBe(second.id)
    expect(playing.episode?.title).toBe('That Would Be Me')
    // Episodes without a file are skipped.
    expect(playing.nextEpisode?.id).toBe(seasonTwo.id)
    expect(playing.nextEpisode?.id).not.toBe(unplayable.id)

    const last = await client.getPlayback({ target: episodeRef(seasonTwo.id) })
    expect(last.episode?.seasonNumber).toBe(2)
    expect(last.nextEpisode).toBeUndefined()
  })

  it('returns audioTracks ordered by isDefault desc then streamIndex asc', async () => {
    const movie = await insertMovie({ title: 'Multi Audio' })
    const file = await attachClaimedFile({ movieId: movie.id })

    await database.db.insert(cinemaAudioTracks).values([
      {
        mediaFileId: file.id,
        streamIndex: 2,
        language: 'fr',
        label: 'French',
        codec: 'ac3',
        channels: 6,
        isDefault: false,
      },
      {
        mediaFileId: file.id,
        streamIndex: 0,
        language: null,
        label: 'Commentary',
        codec: 'aac',
        channels: 2,
        isDefault: false,
      },
      {
        mediaFileId: file.id,
        streamIndex: 1,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
      },
    ])

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })

    expect(
      playback.audioTracks.map((t) => ({
        streamIndex: t.streamIndex,
        language: t.language,
        label: t.label,
        codec: t.codec,
        channels: t.channels,
        isDefault: t.isDefault,
      })),
    ).toEqual([
      {
        streamIndex: 1,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
      },
      {
        streamIndex: 0,
        language: '',
        label: 'Commentary',
        codec: 'aac',
        channels: 2,
        isDefault: false,
      },
      {
        streamIndex: 2,
        language: 'fr',
        label: 'French',
        codec: 'ac3',
        channels: 6,
        isDefault: false,
      },
    ])
    for (const track of playback.audioTracks) {
      expect(track.id).toMatch(/^[0-9a-f-]{36}$/)
    }
  })

  it('returns HLS master playlist source first when capabilities include hls and the file has a video variant', async () => {
    const movie = await insertMovie({ title: 'Multi Audio HLS' })
    const file = await attachClaimedFile({
      movieId: movie.id,
      hlsVideoObjectId: `obj-hls-video-${randomUUID()}`,
    })
    const enObj = `obj-audio-en-${randomUUID()}`
    const frObj = `obj-audio-fr-${randomUUID()}`

    await database.db.insert(iamObjectClaims).values([
      { objectId: enObj, app: 'cinema', bytes: 1024n },
      { objectId: frObj, app: 'cinema', bytes: 1024n },
    ])
    await database.db.insert(cinemaAudioTracks).values([
      {
        mediaFileId: file.id,
        streamIndex: 0,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
        objectId: enObj,
      },
      {
        mediaFileId: file.id,
        streamIndex: 1,
        language: 'fr',
        label: 'French',
        codec: 'aac',
        channels: 2,
        isDefault: false,
        objectId: frObj,
      },
    ])

    const client = cinemaClient(alice.headers)
    const beforeMs = Date.now()
    const withHls = await client.getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['mp4', 'hls'] },
    })

    expect(withHls.sources).toHaveLength(2)
    const [hlsSource, mp4Source] = withHls.sources
    expect(hlsSource!.mimeType).toBe('application/vnd.apple.mpegurl')
    expect(mp4Source!.mimeType).toBe('video/mp4')

    const hlsUrl = new URL(hlsSource!.url)
    expect(hlsUrl.pathname).toBe(`${CINEMA_HLS_PATH}/${file.id}/master.m3u8`)
    expect(hlsUrl.searchParams.get('exp')).toBeTruthy()
    expect(hlsUrl.searchParams.get('sig')).toBeTruthy()

    const expiresAtMs = timestampDate(hlsSource!.expiresAt!).getTime()
    expect(expiresAtMs).toBeGreaterThanOrEqual(
      beforeMs + (READ_TICKET_TTL_SECONDS - 5) * 1000,
    )

    const playlistRes = await app.request(`${hlsUrl.pathname}${hlsUrl.search}`)
    expect(playlistRes.status).toBe(200)
    expect(playlistRes.headers.get('content-type')).toBe(
      'application/vnd.apple.mpegurl',
    )
    const playlistBody = await playlistRes.text()
    expect(playlistBody).toContain('#EXTM3U')
    expect(playlistBody).toContain('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio"')
    expect(playlistBody).toContain('NAME="English (Stereo)"')
    expect(playlistBody).toContain('NAME="French (Stereo)"')

    const withoutHls = await client.getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['mp4'] },
    })
    expect(withoutHls.sources).toHaveLength(1)
    expect(withoutHls.sources[0]!.mimeType).toBe('video/mp4')
  })

  it('returns HLS for a file with a video variant and a single audio track', async () => {
    const movie = await insertMovie({ title: 'Single Rendition' })
    const file = await attachClaimedFile({
      movieId: movie.id,
      hlsVideoObjectId: `obj-single-video-${randomUUID()}`,
    })
    const enObj = `obj-audio-only-en-${randomUUID()}`

    await database.db
      .insert(iamObjectClaims)
      .values({ objectId: enObj, app: 'cinema', bytes: 1024n })
    await database.db.insert(cinemaAudioTracks).values([
      {
        mediaFileId: file.id,
        streamIndex: 0,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
        objectId: enObj,
      },
      {
        mediaFileId: file.id,
        streamIndex: 1,
        language: 'es',
        label: 'Spanish',
        codec: 'aac',
        channels: 2,
        isDefault: false,
        objectId: null,
      },
    ])

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['hls', 'mp4'] },
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'application/vnd.apple.mpegurl',
      'video/mp4',
    ])
  })

  it('returns only progressive MP4 source when a file with a video variant has no audio stored on its own', async () => {
    const movie = await insertMovie({ title: 'Video Only Variant' })
    const file = await attachClaimedFile({
      movieId: movie.id,
      hlsVideoObjectId: `obj-silent-video-${randomUUID()}`,
    })
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: file.id,
      streamIndex: 0,
      language: 'en',
      label: 'English',
      codec: 'aac',
      channels: 2,
      isDefault: true,
      objectId: null,
    })

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['hls', 'mp4'] },
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'video/mp4',
    ])
  })

  it('returns only progressive MP4 source when the file has no video variant, whatever its audio', async () => {
    const movie = await insertMovie({ title: 'Missing HLS Video' })
    const file = await attachClaimedFile({ movieId: movie.id })
    const enObj = `obj-audio-nohls-en-${randomUUID()}`
    const frObj = `obj-audio-nohls-fr-${randomUUID()}`

    await database.db.insert(iamObjectClaims).values([
      { objectId: enObj, app: 'cinema', bytes: 1024n },
      { objectId: frObj, app: 'cinema', bytes: 1024n },
    ])
    await database.db.insert(cinemaAudioTracks).values([
      {
        mediaFileId: file.id,
        streamIndex: 0,
        language: 'en',
        label: 'English',
        codec: 'aac',
        channels: 2,
        isDefault: true,
        objectId: enObj,
      },
      {
        mediaFileId: file.id,
        streamIndex: 1,
        language: 'fr',
        label: 'French',
        codec: 'aac',
        channels: 2,
        isDefault: false,
        objectId: frObj,
      },
    ])

    const playback = await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['hls', 'mp4'] },
    })
    expect(playback.sources).toHaveLength(1)
    expect(playback.sources[0]!.mimeType).toBe('video/mp4')
  })
})

describe('playback events', () => {
  async function eventsFor(userId: string) {
    return database.db
      .select()
      .from(cinemaPlaybackEvents)
      .where(eq(cinemaPlaybackEvents.userId, userId))
  }

  it('logs one playback event per GetPlayback link', async () => {
    const movie = await insertMovie()
    const file = await attachClaimedFile({ movieId: movie.id })

    await cinemaClient(alice.headers).getPlayback({
      target: movieRef(movie.id),
    })

    const events = await eventsFor(alice.id)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      movieId: movie.id,
      episodeId: null,
      mediaFileId: file.id,
      kind: 'playback',
    })
  })

  it('logs nothing when the title has no file', async () => {
    const movie = await insertMovie()

    expect(
      await codeOf(
        cinemaClient(alice.headers).getPlayback({
          target: movieRef(movie.id),
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(await eventsFor(alice.id)).toHaveLength(0)
  })

  it('still hands out playback links when the event write fails', async () => {
    const movie = await insertMovie()
    await attachClaimedFile({ movieId: movie.id })
    // A constraint no row can meet makes every insert fail without touching the router.
    await database.db.execute(
      sql`alter table cinema.playback_events add constraint reject_all check (false) not valid`,
    )
    const logs = captureLogs()
    try {
      const client = cinemaClient(alice.headers)
      const playback = await client.getPlayback({ target: movieRef(movie.id) })
      expect(playback.sources).toHaveLength(1)
      expect(logs.lines('error')).toHaveLength(1)
    } finally {
      logs.restore()
      await database.db.execute(
        sql`alter table cinema.playback_events drop constraint reject_all`,
      )
    }
    expect(await eventsFor(alice.id)).toHaveLength(0)
  })
})

describe('a file stored only as HLS pieces', () => {
  async function insertHlsOnlyFile(movieId: string, releasedAt?: Date) {
    const file = await attachClaimedFile({
      movieId,
      mp4: false,
      hlsVideoObjectId: `obj-hls-only-video-${randomUUID()}`,
      releasedAt,
    })
    const audioId = `obj-hls-only-audio-${randomUUID()}`
    await database.db
      .insert(iamObjectClaims)
      .values({ objectId: audioId, app: 'cinema', bytes: 1024n })
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: file.id,
      streamIndex: 1,
      language: 'en',
      label: 'English',
      codec: 'aac',
      channels: 2,
      isDefault: true,
      objectId: audioId,
    })
    return file
  }

  it('plays over HLS alone, with no MP4 source', async () => {
    const movie = await insertMovie({ title: 'HLS Only' })
    const file = await insertHlsOnlyFile(movie.id)
    const client = cinemaClient(alice.headers)

    const playback = await client.getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['hls', 'mp4'] },
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'application/vnd.apple.mpegurl',
    ])
    expect(playback.mediaFileId).toBe(file.id)
    expect(
      await client.getPlaybackFile({ target: movieRef(movie.id) }),
    ).toMatchObject({ mediaFileId: file.id })
  })

  it('refuses a device without HLS, and logs no playback', async () => {
    const movie = await insertMovie({ title: 'HLS Only, MP4 Device' })
    await insertHlsOnlyFile(movie.id)

    const err = await catchConnectError(
      cinemaClient(alice.headers).getPlayback({
        target: movieRef(movie.id),
        capabilities: { containers: ['mp4'] },
      }),
    )
    expect(err?.code).toBe(Code.FailedPrecondition)
    expect(err?.rawMessage).toBe('device does not play HLS')
    expect(err?.findDetails(NoPlayableSourceErrorSchema)).toHaveLength(1)
    expect(await database.db.select().from(cinemaPlaybackEvents)).toEqual([])
  })

  it('offers no MP4 source once the MP4 claim is released and the variant still plays', async () => {
    const movie = await insertMovie({ title: 'MP4 Released' })
    const file = await attachClaimedFile({
      movieId: movie.id,
      releasedAt: new Date(),
      hlsVideoObjectId: `obj-released-mp4-video-${randomUUID()}`,
    })
    const audioId = `obj-released-mp4-audio-${randomUUID()}`
    await database.db
      .insert(iamObjectClaims)
      .values({ objectId: audioId, app: 'cinema', bytes: 1024n })
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: file.id,
      streamIndex: 1,
      codec: 'aac',
      channels: 2,
      isDefault: true,
      objectId: audioId,
    })
    const client = cinemaClient(alice.headers)

    const playback = await client.getPlayback({
      target: movieRef(movie.id),
      capabilities: { containers: ['hls', 'mp4'] },
    })
    expect(playback.sources.map((source) => source.mimeType)).toEqual([
      'application/vnd.apple.mpegurl',
    ])
    expect(
      await codeOf(
        client.getPlayback({
          target: movieRef(movie.id),
          capabilities: { containers: ['mp4'] },
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })

  it('is unavailable once its video variant claim is released', async () => {
    const movie = await insertMovie({ title: 'HLS Only, Released' })
    await insertHlsOnlyFile(movie.id, new Date())
    const client = cinemaClient(alice.headers)

    expect(
      await codeOf(
        client.getPlayback({
          target: movieRef(movie.id),
          capabilities: { containers: ['hls', 'mp4'] },
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await client.getPlaybackFile({ target: movieRef(movie.id) }),
    ).toMatchObject({ mediaFileId: '' })
  })
})

describe('GetPlaybackFile', () => {
  it('returns the file GetPlayback plays, and empty before any file is stored', async () => {
    const movie = await insertMovie()
    const client = cinemaClient(alice.headers)

    expect(
      await client.getPlaybackFile({ target: movieRef(movie.id) }),
    ).toMatchObject({ mediaFileId: '' })

    const file = await attachClaimedFile({ movieId: movie.id })
    const { mediaFileId } = await client.getPlaybackFile({
      target: movieRef(movie.id),
    })
    expect(mediaFileId).toBe(file.id)
    const playback = await client.getPlayback({ target: movieRef(movie.id) })
    expect(playback.mediaFileId).toBe(file.id)
  })

  it('logs no playback event', async () => {
    const { episode } = await insertEpisode()
    await attachClaimedFile({ episodeId: episode.id })

    await cinemaClient(bob.headers).getPlaybackFile({
      target: episodeRef(episode.id),
    })

    const events = await database.db
      .select()
      .from(cinemaPlaybackEvents)
      .where(eq(cinemaPlaybackEvents.userId, bob.id))
    expect(events).toHaveLength(0)
  })

  it('returns NotFound for a movie never in the library', async () => {
    expect(
      await codeOf(
        cinemaClient(alice.headers).getPlaybackFile({
          target: movieRef(randomUUID()),
        }),
      ),
    ).toBe(Code.NotFound)
  })
})

describe('qualities and players', () => {
  const HLS_BROWSER = { containers: ['hls'], videoCodecs: ['h264', 'hevc'] }
  const APPLE_APP = { ...HLS_BROWSER, hdr: true, dolbyVision: true }

  // A movie with the named videos, the original first, and one audio track.
  async function insertVideos(...names: Array<keyof typeof VIDEOS>) {
    const movie = await insertMovie()
    const ids = names.map((name) => `obj-${name}-${randomUUID()}`)
    const file = await attachClaimedFile({
      movieId: movie.id,
      hlsVideoObjectId: ids[0],
      mp4: false,
    })
    const audioId = `obj-quality-audio-${randomUUID()}`
    await database.db.insert(iamObjectClaims).values(
      [...ids.slice(1), audioId].map((objectId) => ({
        objectId,
        app: 'cinema' as const,
        bytes: 4096n,
      })),
    )
    await database.db.insert(cinemaAudioTracks).values({
      mediaFileId: file.id,
      streamIndex: 1,
      codec: 'aac',
      objectId: audioId,
    })
    for (const [index, objectId] of ids.entries()) {
      if (index > 0) {
        await createVideoVariant(database.db, file.id, objectId)
      }
      await createObjectLayout(
        database.db,
        objectId,
        videoLayout(VIDEOS[names[index]!]),
      )
    }
    return movieRef(movie.id)
  }

  async function masterBody(url: string) {
    const { pathname, search } = new URL(url)
    const res = await app.request(`${pathname}${search}`)
    expect(res.status).toBe(200)
    return res.text()
  }

  it('lists the qualities this device plays and signs its cap into the master', async () => {
    const target = await insertVideos('hevc_4k_hdr', 'h264_1080p', 'h264_720p')
    const client = cinemaClient(alice.headers)

    const browser = await client.getPlayback({
      target,
      capabilities: {
        ...HLS_BROWSER,
        maxQuality: QualityTier.QUALITY_TIER_720P,
      },
    })
    expect(browser.qualityTiers).toEqual([
      QualityTier.QUALITY_TIER_1080P,
      QualityTier.QUALITY_TIER_720P,
    ])
    const capped = await masterBody(browser.sources[0]!.url)
    expect(capped).toContain('RESOLUTION=1280x720')
    expect(capped).not.toContain('RESOLUTION=1920x1080')

    const appleTv = await client.getPlayback({
      target,
      capabilities: { ...APPLE_APP, maxQuality: QualityTier.QUALITY_TIER_4K },
    })
    expect(appleTv.qualityTiers).toEqual([
      QualityTier.QUALITY_TIER_4K,
      QualityTier.QUALITY_TIER_1080P,
      QualityTier.QUALITY_TIER_720P,
    ])
    expect(await masterBody(appleTv.sources[0]!.url)).toContain(
      'VIDEO-RANGE=PQ',
    )
  })

  it('returns an AirPlay master built for an Apple TV, with the same cap', async () => {
    const target = await insertVideos('hevc_4k_hdr', 'h264_1080p')
    const client = cinemaClient(alice.headers)
    const at = async (maxQuality: QualityTier) => {
      const playback = await client.getPlayback({
        target,
        capabilities: { ...HLS_BROWSER, maxQuality },
      })
      expect(await masterBody(playback.sources[0]!.url)).not.toContain(
        'VIDEO-RANGE=PQ',
      )
      return masterBody(playback.airplaySource!.url)
    }
    expect(await at(QualityTier.QUALITY_TIER_4K)).toContain('VIDEO-RANGE=PQ')
    expect(await at(QualityTier.QUALITY_TIER_1080P)).not.toContain(
      'VIDEO-RANGE=PQ',
    )
  })

  it('refuses Dolby Vision 5 as Apple only where it is not decoded, and logs no playback', async () => {
    const target = await insertVideos('dolby_vision_5')
    const client = cinemaClient(alice.headers)
    const before = await database.db.$count(cinemaPlaybackEvents)
    const err = await catchConnectError(
      client.getPlayback({ target, capabilities: HLS_BROWSER }),
    )
    expect(err?.code).toBe(Code.FailedPrecondition)
    expect(err?.findDetails(NoPlayableSourceErrorSchema)[0]?.reason).toBe(
      NoPlayableSourceReason.APPLE_DEVICES_ONLY,
    )
    expect(await database.db.$count(cinemaPlaybackEvents)).toBe(before)

    const apple = await client.getPlayback({ target, capabilities: APPLE_APP })
    expect(apple.sources).toHaveLength(1)
  })
})
