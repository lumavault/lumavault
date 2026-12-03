import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import {
  CinemaSourcesService,
  DownloadJobStatus,
  type DownloadTask,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { createStorageGateway } from '#/lib/storage-gateway.js'
import { createTmdbClient } from '#/lib/tmdb/index.js'
import { RPC_PREFIX } from '#/routes.js'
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
import { startTestGateway, type TestGateway } from '#test/support/gateway.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MOVIE_TMDB_ID = 603
const OTHER_MOVIE_TMDB_ID = 604
const SERIES_TMDB_ID = 1396

let database: TestDatabase
let gw: TestGateway
let ctx: ModuleContext
let app: Hono
let admin: TestUser
let viewer: TestUser

function sourcesClient(headers: Headers): Client<typeof CinemaSourcesService> {
  return createClient(
    CinemaSourcesService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      fetch: async (input, init) => app.request(new Request(input, init)),
      interceptors: [
        (next) => (req) => {
          headers.forEach((value, key) => req.header.set(key, value))
          return next(req)
        },
      ],
    }),
  )
}

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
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

async function queueJob(options: {
  tmdbMovieId?: number
  episode?: [number, number]
  priority?: 'high' | 'medium' | 'low'
  candidates?: StoredCandidate[] | null
}): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId: options.episode
        ? null
        : (options.tmdbMovieId ?? MOVIE_TMDB_ID),
      tmdbSeriesId: options.episode ? SERIES_TMDB_ID : null,
      seasonNumber: options.episode?.[0] ?? null,
      episodeNumber: options.episode?.[1] ?? null,
      displayTitle: 'Some title',
      priority: options.priority ?? 'high',
      candidates:
        options.candidates === undefined
          ? [candidate(0), candidate(1), candidate(2)]
          : options.candidates,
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

async function claim(): Promise<DownloadTask> {
  const res = await sourcesClient(admin.headers).claimDownloadJob({})
  expect(res.task).toBeDefined()
  return res.task!
}

// Uploads a file to the Gateway with a ticket from PrepareDownloadUpload, as the downloader does.
async function store(task: DownloadTask, bytes = mp4Bytes()): Promise<string> {
  const { uploadTicket } = await sourcesClient(
    admin.headers,
  ).prepareDownloadUpload({
    jobId: task.jobId,
    leaseToken: task.leaseToken,
    sizeBytes: BigInt(bytes.byteLength),
  })
  const sdk = new LumaVaultClient({ baseUrl: gw.baseUrl })
  const uploaded = await sdk.upload(bytes, {
    namespace: Namespace.CINEMA,
    filename: 'download.mp4',
    mimeType: 'video/mp4',
    ticket: uploadTicket,
  })
  return uploaded.id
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
        title: id === MOVIE_TMDB_ID ? 'The Matrix' : 'Other Movie',
        overview: '',
        releaseYear: 1999,
        runtimeMinutes: 136,
        posterPath: null,
        backdropPath: null,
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

  admin = await signUp(ctx, 'downloader@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, admin.id))
  viewer = await signUp(ctx, 'viewer@example.com')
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

describe('a fake downloader working a job', () => {
  it('claims, stores, and finishes a movie, which becomes playable', async () => {
    const jobId = await queueJob({})
    const client = sourcesClient(admin.headers)

    const task = await claim()
    expect(task.jobId).toBe(jobId)
    expect(task.location?.location).toEqual({
      case: 'httpsUrl',
      value: 'https://cdn.example.com/0.mp4',
    })
    expect(task.sizeBytes).toBe(1000n)

    const progress = await client.reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 500n,
      totalBytes: 1000n,
    })
    expect(progress.cancelled).toBe(false)
    expect(progress.leaseExpiresAt).toBeDefined()

    const objectId = await store(task)
    const { mediaFileId } = await client.finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
    })

    const playable = await getPlayableMovieIdsByTmdbIds(ctx.db, [MOVIE_TMDB_ID])
    expect(playable.has(MOVIE_TMDB_ID)).toBe(true)
    const [file] = await ctx.db
      .select()
      .from(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    expect(file?.objectId).toBe(objectId)
    expect(file?.movieId).toBe(playable.get(MOVIE_TMDB_ID))

    const [claimRow] = await ctx.db
      .select()
      .from(iamObjectClaims)
      .where(eq(iamObjectClaims.objectId, objectId))
    expect(claimRow).toMatchObject({
      app: 'cinema',
      householdId: null,
      uploadedBy: null,
      reservationId: null,
    })

    const job = await jobRow(jobId)
    expect(job.status).toBe('ready')
    expect(job.mediaFileId).toBe(mediaFileId)

    // A retry after a lost reply gets the same file.
    const again = await client.finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
    })
    expect(again.mediaFileId).toBe(mediaFileId)
  })

  it('adds a requested episode linked to its series', async () => {
    const jobId = await queueJob({ episode: [1, 2] })
    const task = await claim()
    const objectId = await store(task)
    const { mediaFileId } = await sourcesClient(
      admin.headers,
    ).finishDownloadJob({ jobId, leaseToken: task.leaseToken, objectId })

    const [row] = await ctx.db
      .select({ file: cinemaMediaFiles, episode: cinemaEpisodes })
      .from(cinemaMediaFiles)
      .innerJoin(
        cinemaEpisodes,
        eq(cinemaEpisodes.id, cinemaMediaFiles.episodeId),
      )
      .where(eq(cinemaMediaFiles.id, mediaFileId))
    expect(row?.episode).toMatchObject({ seasonNumber: 1, episodeNumber: 2 })
  })

  it('releases the new object and ends ready when the title already has a file', async () => {
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix', overview: '' })
      .returning()
    const existingObject = `obj-existing-${Date.now()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId: existingObject, app: 'cinema', bytes: 10n })
    const [existing] = await ctx.db
      .insert(cinemaMediaFiles)
      .values({
        objectId: existingObject,
        filename: 'old.mp4',
        container: 'mp4',
        movieId: movie!.id,
      })
      .returning()

    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task)
    const res = await sourcesClient(admin.headers).finishDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      objectId,
    })

    expect(res.mediaFileId).toBe(existing!.id)
    expect(await ctx.gateway.stat(objectId)).toBeNull()
    expect((await jobRow(jobId)).status).toBe('ready')
  })

  it('refuses a file that is not MP4 or MOV and removes it', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    const objectId = await store(task, new Uint8Array(64).fill(7))
    expect(
      await codeOf(
        sourcesClient(admin.headers).finishDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          objectId,
        }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(await ctx.gateway.stat(objectId)).toBeNull()
    expect((await jobRow(jobId)).status).toBe('downloading')
  })

  it('hands out the highest-priority job that has candidates', async () => {
    await queueJob({ tmdbMovieId: OTHER_MOVIE_TMDB_ID, priority: 'low' })
    await queueJob({ episode: [1, 1], priority: 'high', candidates: null })
    const medium = await queueJob({ priority: 'medium' })

    expect((await claim()).jobId).toBe(medium)
    expect((await claim()).target?.target).toEqual({
      case: 'tmdbMovieId',
      value: OTHER_MOVIE_TMDB_ID,
    })
    const res = await sourcesClient(admin.headers).claimDownloadJob({})
    expect(res.task).toBeUndefined()
  })
  it('never deletes an object that is already claimed when finishing fails', async () => {
    const firstJob = await queueJob({})
    const first = await claim()
    const objectId = await store(first)
    await sourcesClient(admin.headers).finishDownloadJob({
      jobId: firstJob,
      leaseToken: first.leaseToken,
      objectId,
    })

    const secondJob = await queueJob({ tmdbMovieId: OTHER_MOVIE_TMDB_ID })
    const second = await claim()
    expect(
      await codeOf(
        sourcesClient(admin.headers).finishDownloadJob({
          jobId: secondJob,
          leaseToken: second.leaseToken,
          objectId,
        }),
      ),
    ).toBe(Code.AlreadyExists)
    expect(await ctx.gateway.stat(objectId)).not.toBeNull()
    expect((await jobRow(secondJob)).status).toBe('downloading')
  })
})

describe('FailDownloadJob', () => {
  it('hands back the next candidate, then marks the job unavailable after the third', async () => {
    const jobId = await queueJob({})
    const client = sourcesClient(admin.headers)
    const task = await claim()

    const first = await client.failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'connection reset',
    })
    expect(first.next?.location?.location.value).toBe(
      'https://cdn.example.com/1.mp4',
    )
    expect(first.next?.leaseToken).toBe(task.leaseToken)

    const second = await client.failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'timed out',
    })
    expect(second.next?.location?.location.value).toBe(
      'https://cdn.example.com/2.mp4',
    )

    const third = await client.failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'not a video',
    })
    expect(third.next).toBeUndefined()

    const job = await jobRow(jobId)
    expect(job).toMatchObject({
      status: 'unavailable',
      attempts: 3,
      error: 'not a video',
    })
    expect(
      await codeOf(
        client.failDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          error: '',
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })

  it('marks the job unavailable when it runs out of candidates early', async () => {
    const jobId = await queueJob({ candidates: [candidate(0)] })
    const task = await claim()
    const res = await sourcesClient(admin.headers).failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'gone',
    })
    expect(res.next).toBeUndefined()
    expect((await jobRow(jobId)).status).toBe('unavailable')
  })
})

describe('cancelling a job', () => {
  it('tells the downloader, refuses its later calls, and removes its upload', async () => {
    const jobId = await queueJob({})
    const client = sourcesClient(admin.headers)
    const task = await claim()
    const objectId = await store(task)

    const cancelled = await client.cancelDownloadJob({ jobId })
    expect(cancelled.job?.status).toBe(DownloadJobStatus.CANCELLED)
    // Cancelling again succeeds.
    await client.cancelDownloadJob({ jobId })

    const progress = await client.reportDownloadProgress({
      jobId,
      leaseToken: task.leaseToken,
      downloadedBytes: 1n,
    })
    expect(progress.cancelled).toBe(true)
    expect(
      await codeOf(
        client.prepareDownloadUpload({
          jobId,
          leaseToken: task.leaseToken,
          sizeBytes: 10n,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(
      await codeOf(
        client.finishDownloadJob({
          jobId,
          leaseToken: task.leaseToken,
          objectId,
        }),
      ),
    ).toBe(Code.FailedPrecondition)
    expect(await ctx.gateway.stat(objectId)).toBeNull()
  })

  it('refuses to cancel a finished job and reports a missing one', async () => {
    const jobId = await queueJob({})
    const task = await claim()
    await sourcesClient(admin.headers).failDownloadJob({
      jobId,
      leaseToken: task.leaseToken,
      error: 'x',
    })
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'unavailable' })
      .where(eq(cinemaDownloadJobs.id, jobId))
    const client = sourcesClient(admin.headers)
    expect(await codeOf(client.cancelDownloadJob({ jobId }))).toBe(
      Code.FailedPrecondition,
    )
    expect(
      await codeOf(
        client.cancelDownloadJob({
          jobId: '00000000-0000-4000-8000-000000000000',
        }),
      ),
    ).toBe(Code.NotFound)
  })
})

describe('ListDownloadJobs', () => {
  it('lists jobs newest first across pages', async () => {
    const ids: string[] = []
    for (const tmdbMovieId of [701, 702, 703]) {
      ids.push(await queueJob({ tmdbMovieId }))
    }
    const client = sourcesClient(admin.headers)
    const first = await client.listDownloadJobs({ pageSize: 2 })
    expect(first.jobs.map((j) => j.id)).toEqual([ids[2], ids[1]])
    expect(first.jobs[0]?.candidates.map((c) => c.streamTitle)).toEqual([
      'Stream 0',
      'Stream 1',
      'Stream 2',
    ])
    const second = await client.listDownloadJobs({
      pageSize: 2,
      pageToken: first.nextPageToken,
    })
    expect(second.jobs.map((j) => j.id)).toEqual([ids[0]])
    expect(second.nextPageToken).toBe('')
  })
})

describe('access', () => {
  it('gives a viewer PermissionDenied on every downloader and job RPC', async () => {
    const jobId = await queueJob({})
    const lease = { jobId, leaseToken: '00000000-0000-4000-8000-000000000000' }
    const client = sourcesClient(viewer.headers)
    const calls: (() => Promise<unknown>)[] = [
      () => client.claimDownloadJob({}),
      () => client.reportDownloadProgress({ ...lease, downloadedBytes: 0n }),
      () => client.prepareDownloadUpload({ ...lease, sizeBytes: 10n }),
      () => client.finishDownloadJob({ ...lease, objectId: 'obj' }),
      () => client.failDownloadJob({ ...lease, error: 'x' }),
      () => client.listDownloadJobs({}),
      () => client.cancelDownloadJob({ jobId }),
    ]
    for (const call of calls) {
      expect(await codeOf(call())).toBe(Code.PermissionDenied)
    }
    expect((await jobRow(jobId)).status).toBe('queued')
  })
})
