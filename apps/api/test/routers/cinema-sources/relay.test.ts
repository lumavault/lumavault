import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  DownloadStep,
  QualityPreset,
  RelayPlaybackState,
  RelayStreamFormat,
  RequestMode,
  RequestStatus,
  VideoCodec,
  ViewerStep,
  type DownloadTask,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { App, IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { HOUSEHOLD_OWNER_ROLE, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { TicketError, verifyRelayTicket } from '#/auth/tickets.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { createStorageGateway } from '#/lib/storage-gateway.js'
import { createTmdbClient } from '#/lib/tmdb/index.js'
import { CINEMA_HLS_PATH, RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import {
  createTestContext,
  signUp,
  TEST_ENV,
  type TestUser,
} from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { claimObject } from '#test/support/cinema-objects.js'
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MOVIE_TMDB_ID = 603
const SERIES_TMDB_ID = 1396
const SIX_HOURS_MS = 6 * 60 * 60 * 1000

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let admin: TestUser
let viewer: TestUser
let otherViewer: TestUser
let outsider: TestUser

function transport(headers: Headers) {
  return createConnectTransport({
    baseUrl: `http://api.test${RPC_PREFIX}`,
    fetch: async (input, init) => app.request(new Request(input, init)),
    interceptors: [
      (next) => (req) => {
        headers.forEach((value, key) => req.header.set(key, value))
        return next(req)
      },
    ],
  })
}

function sourcesClient(headers: Headers): Client<typeof CinemaSourcesService> {
  return createClient(CinemaSourcesService, transport(headers))
}

function cinemaClient(headers: Headers): Client<typeof CinemaService> {
  return createClient(CinemaService, transport(headers))
}

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

async function makeCinemaViewer(email: string): Promise<TestUser> {
  const account = await signUp(ctx, email)
  const org = await createOrganization(ctx.db, {
    name: `${email} household`,
    createdAt: new Date(),
  })
  await createMember(ctx.db, {
    organizationId: org.id,
    userId: account.id,
    role: HOUSEHOLD_OWNER_ROLE,
    createdAt: new Date(),
  })
  await createHousehold(ctx.db, {
    householdId: org.id,
    storageCapBytes: 10n * 2n ** 30n,
    enabledApps: ['cinema'],
    memberLimit: 5,
  })
  return account
}

// The start of an MP4 file, enough for the container check.
function mp4Bytes(): Uint8Array {
  const buf = new Uint8Array(64)
  const view = new DataView(buf.buffer)
  view.setUint32(0, 24, false)
  buf.set(Buffer.from('ftypisom', 'ascii'), 4)
  buf.set(Buffer.from('isomavc1', 'ascii'), 16)
  return buf
}

function candidate(n: number): StoredCandidate {
  return {
    sourceId: '00000000-0000-4000-8000-000000000001',
    sourceName: 'Test Source',
    streamTitle: `Stream ${n}`,
    transport: 'https',
    httpsUrl: `https://cdn.example.com/${n}.mp4`,
    sizeBytes: 1000 + n,
  }
}

async function queueJob(
  options: {
    episode?: [number, number]
    mode?: 'when_ready' | 'asap' | 'wait_for_quality'
  } = {},
): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId: options.episode ? null : MOVIE_TMDB_ID,
      tmdbSeriesId: options.episode ? SERIES_TMDB_ID : null,
      seasonNumber: options.episode?.[0] ?? null,
      episodeNumber: options.episode?.[1] ?? null,
      displayTitle: 'Some title',
      priority: 'high',
      mode: options.mode ?? 'asap',
      candidates: [candidate(0), candidate(1), candidate(2)],
    })
    .returning()
  return row!.id
}

async function jobRow(jobId: string) {
  const [row] = await ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.id, jobId))
  return row!
}

const movieTarget = {
  target: { case: 'tmdbMovieId' as const, value: MOVIE_TMDB_ID },
} as SourceTarget

function episodeTarget(season: number, episode: number): SourceTarget {
  return {
    target: {
      case: 'episode',
      value: {
        tmdbSeriesId: SERIES_TMDB_ID,
        seasonNumber: season,
        episodeNumber: episode,
      },
    },
  } as SourceTarget
}

// Claims the queued Play now job and reports its first candidate as the race winner.
async function claimAndWin(): Promise<DownloadTask> {
  const client = sourcesClient(admin.headers)
  const { task } = await client.claimDownloadJob({})
  expect(task).toBeDefined()
  await client.reportRaceWinner({
    jobId: task!.jobId,
    leaseToken: task!.leaseToken,
    candidateIndex: 0,
  })
  return task!
}

function startServing(
  task: DownloadTask,
  format = RelayStreamFormat.FILE,
): Promise<unknown> {
  return sourcesClient(admin.headers).startServingDownload({
    jobId: task.jobId,
    leaseToken: task.leaseToken,
    format,
  })
}

// Uploads a file and finishes the job, as the downloader does once the download is done.
async function finish(task: DownloadTask): Promise<string> {
  const client = sourcesClient(admin.headers)
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const prepared = await sdk.prepareUpload(mp4Bytes())
  const { uploadTicket } = await client.prepareDownloadUpload({
    jobId: task.jobId,
    leaseToken: task.leaseToken,
    sizeBytes: 64n,
    manifestHash: prepared.manifestHash,
  })
  const uploaded = await sdk.upload(prepared, {
    namespace: Namespace.CINEMA,
    filename: 'download.mp4',
    mimeType: 'video/mp4',
    ticket: uploadTicket,
  })
  const { mediaFileId } = await client.finishDownloadJob({
    jobId: task.jobId,
    leaseToken: task.leaseToken,
    objectId: uploaded.id,
    quality: {
      height: 1080,
      videoCodec: VideoCodec.H264,
      durationMs: 8_160_000n,
      matchedPreset: QualityPreset.QUALITY_PRESET_1080P,
    },
  })
  return mediaFileId
}

// Gives a finished file the video variant and stored audio track GetPlayback needs.
async function addHlsCopies(mediaFileId: string): Promise<void> {
  await database.db.insert(cinemaVideoVariants).values({
    mediaFileId,
    objectId: await claimObject(database, 64n),
  })
  await database.db.insert(cinemaAudioTracks).values({
    mediaFileId,
    streamIndex: 1,
    codec: 'aac',
    channels: 2,
    isDefault: true,
    objectId: await claimObject(database, 64n),
  })
}

// Stores a WebVTT track on the Gateway and attaches it, as the downloader does after finishing.
async function attachSubtitle(mediaFileId: string): Promise<void> {
  const vtt = new TextEncoder().encode(
    'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n',
  )
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const upload = await sdk.prepareUpload(vtt)
  const prepared = await createClient(
    IamService,
    transport(admin.headers),
  ).prepareUpload({
    app: App.CINEMA,
    sizeBytes: BigInt(vtt.byteLength),
    sharedLibrary: true,
    manifestHash: upload.manifestHash,
  })
  const uploaded = await sdk.upload(upload, {
    namespace: Namespace.CINEMA,
    filename: 'download.ja.vtt',
    mimeType: 'text/vtt',
    ticket: prepared.uploadTicket,
  })
  await cinemaClient(admin.headers).addSubtitleTrack({
    mediaFileId,
    reservationId: prepared.reservationId,
    objectId: uploaded.id,
    language: 'ja',
    label: 'Japanese',
    isDefault: true,
  })
}

function relayPlayback(account: TestUser, target = movieTarget) {
  return sourcesClient(account.headers).getRelayPlayback({ target })
}

beforeAll(async () => {
  ;[database, gw] = await Promise.all([
    createTestDatabase(),
    startTestGateway(),
  ])
  await pushAllSchemas(database)
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getMovie(id: number) {
      return {
        tmdbId: id,
        title: 'The Matrix',
        overview: '',
        releaseYear: 1999,
        runtimeMinutes: 136,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
      }
    },
    async getSeries(id: number) {
      return {
        tmdbId: id,
        title: 'Breaking Bad',
        overview: '',
        firstAirYear: 2008,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
        seasons: [],
      }
    },
    async getSeason(id: number, seasonNumber: number) {
      return {
        tmdbSeriesId: id,
        seasonNumber,
        episodes: [1, 2].map((n) => ({
          tmdbId: seasonNumber * 100 + n,
          episodeNumber: n,
          title: `Episode ${n}`,
          overview: '',
          airDate: '2008-01-20',
          runtimeMinutes: 45,
          stillPath: null,
        })),
      }
    },
  }
  ctx = createTestContext(database, {
    env: { LUMAVAULT_GATEWAY_URL: gw.baseUrl },
    gateway: createStorageGateway({
      baseUrl: gw.baseUrl,
      serviceKey: TEST_ENV.LUMAVAULT_SERVICE_KEY,
    }),
    tmdb,
  })
  app = createApp(ctx, await loadModules())

  admin = await signUp(ctx, 'relay-admin@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, admin.id))
  viewer = await makeCinemaViewer('relay-viewer@example.com')
  otherViewer = await makeCinemaViewer('relay-other@example.com')
  outsider = await signUp(ctx, 'relay-outsider@example.com')
}, 120_000)

afterAll(async () => {
  gw?.stop()
  await database?.drop()
})

beforeEach(async () => {
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
})

describe('GetRelayPlayback', () => {
  it('says Preparing until the job serves, then hands out a signed relay link', async () => {
    const jobId = await queueJob()
    expect((await relayPlayback(viewer)).state).toBe(
      RelayPlaybackState.PREPARING,
    )

    const task = await claimAndWin()
    const preparing = await relayPlayback(viewer)
    expect(preparing.state).toBe(RelayPlaybackState.PREPARING)
    expect(preparing.stream).toBeUndefined()
    expect(preparing.libraryTarget).toBeUndefined()

    await startServing(task)
    const before = Date.now()
    const res = await relayPlayback(viewer)
    expect(res.state).toBe(RelayPlaybackState.READY)
    expect(res.mode).toBe(RequestMode.ASAP)
    expect(res.stream?.format).toBe(RelayStreamFormat.FILE)

    const url = new URL(res.stream!.url)
    expect(url.origin).toBe(TEST_ENV.LUMAVAULT_RELAY_URL)
    expect(url.pathname).toBe(`/v1/jobs/${jobId}/stream`)
    const token = url.searchParams.get('token')!
    const claims = verifyRelayTicket(ctx.config.relaySecret, token)
    expect(claims).toMatchObject({ jobId, userId: viewer.id })
    expect(claims.exp * 1000).toBeGreaterThanOrEqual(
      before + SIX_HOURS_MS - 1000,
    )
    expect(claims.exp * 1000).toBeLessThanOrEqual(Date.now() + SIX_HOURS_MS)
    expect(Number(res.stream!.expiresAt!.seconds)).toBe(claims.exp)
    // Only the relay secret signs relay links.
    expect(() => verifyRelayTicket(ctx.config.ticketSecret, token)).toThrow(
      TicketError,
    )

    // Another viewer who can request the title gets a link of their own.
    const other = await relayPlayback(otherViewer)
    const otherToken = new URL(other.stream!.url).searchParams.get('token')!
    expect(verifyRelayTicket(ctx.config.relaySecret, otherToken).userId).toBe(
      otherViewer.id,
    )
  })

  it('serves a Wait for quality job the same way', async () => {
    const jobId = await queueJob({ mode: 'wait_for_quality' })
    expect(await relayPlayback(viewer)).toMatchObject({
      state: RelayPlaybackState.PREPARING,
      mode: RequestMode.WAIT_FOR_QUALITY,
    })
    const task = await claimAndWin()
    expect(task.mode).toBe(RequestMode.WAIT_FOR_QUALITY)
    await startServing(task)

    const res = await relayPlayback(viewer)
    expect(res.state).toBe(RelayPlaybackState.READY)
    expect(res.mode).toBe(RequestMode.WAIT_FOR_QUALITY)
    const token = new URL(res.stream!.url).searchParams.get('token')!
    expect(verifyRelayTicket(ctx.config.relaySecret, token)).toMatchObject({
      jobId,
      userId: viewer.id,
    })
  })

  it('adds the title to the library with no file when the job starts serving', async () => {
    await queueJob()
    const task = await claimAndWin()
    await startServing(task)

    const [movie] = await ctx.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.tmdbId, MOVIE_TMDB_ID))
    expect(movie).toBeDefined()
    const res = await relayPlayback(viewer)
    expect(res.libraryTarget?.target).toEqual({
      case: 'movieId',
      value: movie!.id,
    })
    expect(
      (await getPlayableMovieIdsByTmdbIds(ctx.db, [MOVIE_TMDB_ID])).size,
    ).toBe(0)
  })

  it('serves an HLS job from its playlist and names the library episode', async () => {
    const jobId = await queueJob({ episode: [1, 2] })
    const task = await claimAndWin()
    await startServing(task, RelayStreamFormat.HLS)

    const res = await relayPlayback(viewer, episodeTarget(1, 2))
    expect(res.stream?.format).toBe(RelayStreamFormat.HLS)
    expect(new URL(res.stream!.url).pathname).toBe(
      `/v1/jobs/${jobId}/index.m3u8`,
    )
    const [episode] = await ctx.db.select().from(cinemaEpisodes)
    expect(res.libraryTarget?.target).toEqual({
      case: 'episodeId',
      value: episode!.id,
    })
  })

  it('says Still preparing while the relay reports a stall', async () => {
    await queueJob()
    const task = await claimAndWin()
    await startServing(task)
    const progress = (stalled: boolean) =>
      sourcesClient(admin.headers).reportDownloadProgress({
        jobId: task.jobId,
        leaseToken: task.leaseToken,
        downloadedBytes: 100n,
        stalled,
      })

    await progress(true)
    const stalled = await relayPlayback(viewer)
    expect(stalled.state).toBe(RelayPlaybackState.STILL_PREPARING)
    expect(stalled.stream).toBeUndefined()
    expect(stalled.libraryTarget).toBeDefined()

    await progress(false)
    expect((await relayPlayback(viewer)).state).toBe(RelayPlaybackState.READY)
  })

  it('goes back to Preparing when the job moves on to its next candidate', async () => {
    await queueJob()
    const task = await claimAndWin()
    await startServing(task)
    const { next } = await sourcesClient(admin.headers).failDownloadJob({
      jobId: task.jobId,
      leaseToken: task.leaseToken,
      error: 'stuck',
    })
    expect(next).toBeDefined()
    expect((await relayPlayback(viewer)).state).toBe(
      RelayPlaybackState.PREPARING,
    )
  })

  it('names the viewer step and the percent downloaded', async () => {
    await queueJob()
    const steps = async () => {
      const res = await relayPlayback(viewer)
      return { step: res.step, percent: res.percent }
    }
    expect(await steps()).toEqual({
      step: ViewerStep.WAITING_IN_LINE,
      percent: undefined,
    })

    const task = await claimAndWin()
    expect(await steps()).toEqual({
      step: ViewerStep.CONNECTING,
      percent: undefined,
    })

    const progress = (step: DownloadStep, totalBytes?: bigint) =>
      sourcesClient(admin.headers).reportDownloadProgress({
        jobId: task.jobId,
        leaseToken: task.leaseToken,
        downloadedBytes: 420n,
        totalBytes,
        step,
      })
    await progress(DownloadStep.DOWNLOADING)
    expect(await steps()).toEqual({
      step: ViewerStep.DOWNLOADING,
      percent: undefined,
    })
    await progress(DownloadStep.DOWNLOADING, 1000n)
    expect(await steps()).toEqual({ step: ViewerStep.DOWNLOADING, percent: 42 })
    await progress(DownloadStep.PREPARING_PLAYBACK, 1000n)
    expect(await steps()).toEqual({
      step: ViewerStep.GETTING_READY_TO_PLAY,
      percent: undefined,
    })

    await startServing(task)
    await progress(DownloadStep.DOWNLOADING, 1000n)
    const ready = await relayPlayback(viewer)
    expect(ready.state).toBe(RelayPlaybackState.READY)
    expect(ready.step).toBe(ViewerStep.DOWNLOADING)
    expect(ready.percent).toBe(42)

    await sourcesClient(admin.headers).failDownloadJob({
      jobId: task.jobId,
      leaseToken: task.leaseToken,
      error: 'stuck',
    })
    expect(await steps()).toEqual({
      step: ViewerStep.TRYING_ANOTHER_COPY,
      percent: undefined,
    })
  })

  it('keeps handing out links for 6 hours after the job finishes', async () => {
    const jobId = await queueJob()
    const task = await claimAndWin()
    await startServing(task)
    const mediaFileId = await finish(task)

    // Finishing only adds the file to the movie added when serving started.
    const movies = await ctx.db.select().from(cinemaMovies)
    expect(movies).toHaveLength(1)
    const [file] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    expect(file?.movieId).toBe(movies[0]!.id)

    expect((await relayPlayback(viewer)).state).toBe(RelayPlaybackState.READY)

    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ updatedAt: new Date(Date.now() - SIX_HOURS_MS - 60_000) })
      .where(eq(cinemaDownloadJobs.id, jobId))
    expect(await codeOf(relayPlayback(viewer))).toBe(Code.NotFound)
  })

  it('adds the library file subtitles once the finished download has them', async () => {
    await queueJob()
    const task = await claimAndWin()
    await startServing(task)
    expect((await relayPlayback(viewer)).subtitles).toEqual([])

    const mediaFileId = await finish(task)
    expect((await relayPlayback(viewer)).subtitles).toEqual([])

    await attachSubtitle(mediaFileId)
    const res = await relayPlayback(viewer)
    expect(res.state).toBe(RelayPlaybackState.READY)
    expect(res.subtitles).toHaveLength(1)
    expect(res.subtitles[0]).toMatchObject({
      language: 'ja',
      label: 'Japanese',
      isDefault: true,
    })
    expect(new URL(res.subtitles[0]!.url).origin).toBe(
      new URL(gw.baseUrl).origin,
    )
  })

  it('fails with NotFound when the title has no Play now job', async () => {
    expect(await codeOf(relayPlayback(viewer))).toBe(Code.NotFound)
    await queueJob({ mode: 'when_ready' })
    expect(await codeOf(relayPlayback(viewer))).toBe(Code.NotFound)
  })

  it('refuses viewers without Cinema access', async () => {
    await queueJob()
    const task = await claimAndWin()
    await startServing(task)
    expect(await codeOf(relayPlayback(outsider))).toBe(Code.FailedPrecondition)
  })
})

describe('StartServingDownload', () => {
  it('refuses a When ready job, an unspecified format, a stale lease, and viewers', async () => {
    await queueJob({ mode: 'when_ready' })
    const { task } = await sourcesClient(admin.headers).claimDownloadJob({})
    expect(await codeOf(startServing(task!))).toBe(Code.FailedPrecondition)
    expect(
      await codeOf(startServing(task!, RelayStreamFormat.UNSPECIFIED)),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        startServing({
          ...task!,
          leaseToken: '00000000-0000-4000-8000-000000000000',
        } as DownloadTask),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await codeOf(
        sourcesClient(viewer.headers).startServingDownload({
          jobId: task!.jobId,
          leaseToken: task!.leaseToken,
          format: RelayStreamFormat.FILE,
        }),
      ),
    ).toBe(Code.PermissionDenied)
  })

  it('keeps the first start time when called again', async () => {
    const jobId = await queueJob()
    const task = await claimAndWin()
    await startServing(task)
    const first = (await jobRow(jobId)).servingStartedAt
    await startServing(task, RelayStreamFormat.HLS)
    const row = await jobRow(jobId)
    expect(row.servingStartedAt).toEqual(first)
    expect(row.servingFormat).toBe('hls')
  })
})

describe('a served title with no file yet', () => {
  it('is not in the library for GetPlayback, request statuses, or new requests', async () => {
    await queueJob()
    const task = await claimAndWin()
    await startServing(task)
    const { libraryTarget } = await relayPlayback(viewer)

    expect(
      await codeOf(
        cinemaClient(viewer.headers).getPlayback({ target: libraryTarget }),
      ),
    ).toBe(Code.FailedPrecondition)

    const statuses = await sourcesClient(
      otherViewer.headers,
    ).getRequestStatuses({ targets: [movieTarget] })
    expect(statuses.titles[0]?.status).not.toBe(RequestStatus.READY)

    const requested = await sourcesClient(otherViewer.headers).requestTitle({
      target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
      mode: RequestMode.ASAP,
    })
    expect(requested.titles[0]?.status).toBe(RequestStatus.PREPARING)
  })

  it('plays from the Gateway through GetPlayback once finished, never the relay', async () => {
    await queueJob()
    const task = await claimAndWin()
    await startServing(task)
    const mediaFileId = await finish(task)
    await addHlsCopies(mediaFileId)
    const { libraryTarget } = await relayPlayback(viewer)

    const playback = await cinemaClient(viewer.headers).getPlayback({
      target: libraryTarget,
    })
    expect(playback.sources.length).toBeGreaterThan(0)
    for (const source of playback.sources) {
      expect(new URL(source.url).pathname).toBe(
        `${CINEMA_HLS_PATH}/${mediaFileId}/master.m3u8`,
      )
      expect(source.url).not.toContain(TEST_ENV.LUMAVAULT_RELAY_URL)
    }
  })
})
