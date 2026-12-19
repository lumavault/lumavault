import { randomUUID } from 'node:crypto'
import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  MissingAudio,
  RequestMode,
  RequestStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { HOUSEHOLD_OWNER_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { setSourceEnabled } from '#/data/cinema/source/update-source.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { setSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/update-shared-library-cap.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobEvents,
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { iamObjectClaims, iamSharedLibraryCaps } from '#/db/schemas/iam.js'
import {
  createTmdbClient,
  type TmdbEpisodeDetails,
  type TmdbSeasonDetails,
} from '#/lib/tmdb/index.js'
import { queueNextEpisode } from '#/routers/cinema-sources/auto-queue.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import {
  appDataHooks,
  loadModules,
  type ModuleContext,
} from '#/server/modules.js'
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
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

// Playback queues the next episode in the background without waiting. Spy on it so each test
// can wait for those runs, or one can still be writing when the next test clears the tables.
vi.mock('#/routers/cinema-sources/auto-queue.js', { spy: true })

const SERIES_TMDB_ID = 1396
const AIRED = '2008-01-20'
const UNAIRED = '2999-01-01'

// Season 1 has five aired episodes; season 2 has two aired and one unaired.
const SEASONS: Record<number, string[]> = {
  1: [AIRED, AIRED, AIRED, AIRED, AIRED],
  2: [AIRED, AIRED, UNAIRED],
}

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser
let sourceId: string

function episodes(seasonNumber: number): TmdbEpisodeDetails[] {
  return (SEASONS[seasonNumber] ?? []).map((airDate, i) => ({
    tmdbId: seasonNumber * 100 + i + 1,
    episodeNumber: i + 1,
    title: `Episode ${i + 1}`,
    overview: '',
    airDate,
    runtimeMinutes: 45,
    stillPath: null,
  }))
}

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

function cinemaClient(account: TestUser): Client<typeof CinemaService> {
  return createClient(CinemaService, transport(account.headers))
}

function sourcesClient(account: TestUser): Client<typeof CinemaSourcesService> {
  return createClient(CinemaSourcesService, transport(account.headers))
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

// Adds an episode with a 1024-byte file to the library and returns its library ID.
async function addEpisodeToLibrary(
  seasonNumber: number,
  episodeNumber: number,
): Promise<string> {
  const [series] = await ctx.db
    .insert(cinemaSeries)
    .values({ tmdbId: SERIES_TMDB_ID, title: 'Breaking Bad', overview: '' })
    .onConflictDoUpdate({
      target: cinemaSeries.tmdbId,
      set: { title: 'Breaking Bad' },
    })
    .returning()
  const [episode] = await ctx.db
    .insert(cinemaEpisodes)
    .values({
      seriesId: series!.id,
      tmdbId: seasonNumber * 100 + episodeNumber,
      seasonNumber,
      episodeNumber,
      title: `Episode ${episodeNumber}`,
      overview: '',
    })
    .returning()
  const objectId = `obj-${randomUUID()}`
  await ctx.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: 1024n })
  await ctx.db.insert(cinemaMediaFiles).values({
    objectId,
    filename: 'video.mp4',
    container: 'mp4',
    episodeId: episode!.id,
  })
  return episode!.id
}

function play(account: TestUser, episodeId: string) {
  return cinemaClient(account).getPlayback({
    target: { target: { case: 'episodeId', value: episodeId } },
  })
}

async function jobs() {
  return ctx.db.select().from(cinemaDownloadJobs)
}

// Waits for the job queued in the background after a playback reply.
async function waitForJob(seasonNumber: number, episodeNumber: number) {
  return vi.waitFor(async () => {
    const job = (await jobs()).find(
      (j) =>
        j.seasonNumber === seasonNumber && j.episodeNumber === episodeNumber,
    )
    expect(job).toBeDefined()
    return job!
  })
}

async function statusOf(
  account: TestUser,
  seasonNumber: number,
  episodeNumber: number,
): Promise<RequestStatus> {
  const res = await sourcesClient(account).getRequestStatuses({
    targets: [
      {
        target: {
          case: 'episode',
          value: { tmdbSeriesId: SERIES_TMDB_ID, seasonNumber, episodeNumber },
        },
      },
    ],
  })
  return res.titles[0]!.status
}

beforeAll(async () => {
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getSeriesOriginalLanguage() {
      return 'en'
    },
    async getSeries(id: number) {
      return id === SERIES_TMDB_ID
        ? {
            tmdbId: id,
            title: 'Breaking Bad',
            overview: '',
            firstAirYear: 2008,
            posterPath: null,
            backdropPath: null,
            originalLanguage: null,
            seasons: Object.keys(SEASONS).map((n) => ({
              seasonNumber: Number(n),
              name: `Season ${n}`,
              episodeCount: SEASONS[Number(n)]!.length,
              airDate: AIRED,
            })),
          }
        : null
    },
    async getSeason(
      id: number,
      seasonNumber: number,
    ): Promise<TmdbSeasonDetails | null> {
      return id === SERIES_TMDB_ID && SEASONS[seasonNumber]
        ? { tmdbSeriesId: id, seasonNumber, episodes: episodes(seasonNumber) }
        : null
    },
  }

  database = await createTestDatabase()
  await pushAllSchemas(database)
  const modules = await loadModules()
  ctx = createTestContext(database, { tmdb, apps: appDataHooks(modules) })
  app = createApp(ctx, modules)
  const source = await createSource(ctx.db, {
    manifestUrl: 'https://addon.example/manifest.json',
    name: 'Test Source',
  })
  sourceId = source.id

  alice = await makeCinemaViewer('alice@example.com')
  bob = await makeCinemaViewer('bob@example.com')
})

afterEach(async () => {
  const runs = vi.mocked(queueNextEpisode).mock.results.map((r) => r.value)
  vi.mocked(queueNextEpisode).mockClear()
  await Promise.allSettled(runs)
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(iamSharedLibraryCaps)
  await setSourceEnabled(ctx.db, sourceId, true)
})

describe('queueing the next episode on playback', () => {
  it('queues the next episode for the viewer who pressed play', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    await play(alice, episodeId)

    const job = await waitForJob(1, 5)
    expect(job).toMatchObject({
      tmdbSeriesId: SERIES_TMDB_ID,
      priority: 'medium',
      mode: 'when_ready',
      status: 'queued',
    })
    const requests = await ctx.db.select().from(cinemaRequests)
    expect(requests).toMatchObject([
      { userId: alice.id, jobId: job.id, priority: 'medium' },
    ])
    expect(await statusOf(alice, 1, 5)).toBe(RequestStatus.REQUESTED)
    expect(await statusOf(bob, 1, 5)).toBe(RequestStatus.NOT_REQUESTED)
    const { requests: mine } = await sourcesClient(alice).listMyRequests({})
    expect(mine).toHaveLength(1)
    expect(mine[0]!.mode).toBe(RequestMode.WHEN_READY)
  })

  it("keeps the audio choice of the viewer's newest job on the series", async () => {
    await sourcesClient(alice).requestTitle({
      target: {
        target: {
          case: 'episode',
          value: {
            tmdbSeriesId: SERIES_TMDB_ID,
            seasonNumber: 1,
            episodeNumber: 1,
          },
        },
      },
      audioLanguage: 'hi',
      whenAudioMissing: MissingAudio.STOP,
    })
    const episodeId = await addEpisodeToLibrary(1, 4)

    await play(bob, episodeId)
    const bobs = await waitForJob(1, 5)
    expect(bobs).toMatchObject({
      audioLanguage: null,
      whenAudioMissing: 'fall_back_to_english',
    })
    await ctx.db
      .delete(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.id, bobs.id))

    await play(alice, episodeId)
    expect(await waitForJob(1, 5)).toMatchObject({
      audioLanguage: 'hi',
      whenAudioMissing: 'stop',
    })
  })

  it('keeps asking for the chosen audio after a job fell back to English', async () => {
    await sourcesClient(alice).requestTitle({
      target: {
        target: {
          case: 'episode',
          value: {
            tmdbSeriesId: SERIES_TMDB_ID,
            seasonNumber: 1,
            episodeNumber: 1,
          },
        },
      },
      audioLanguage: 'ja',
    })
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ audioLanguage: 'en', audioCheck: false })
      .where(eq(cinemaDownloadJobs.episodeNumber, 1))
    const episodeId = await addEpisodeToLibrary(1, 4)

    await play(alice, episodeId)
    expect(await waitForJob(1, 5)).toMatchObject({
      audioLanguage: 'ja',
      requestedAudioLanguage: 'ja',
      audioCheck: true,
    })
  })

  it('queues one job and one request when the episode is played again', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    await play(alice, episodeId)
    const job = await waitForJob(1, 5)

    await play(alice, episodeId)
    expect(await queueNextEpisode(ctx, alice.id, episodeId)).toBeNull()
    expect(await jobs()).toHaveLength(1)
    expect(await ctx.db.select().from(cinemaRequests)).toHaveLength(1)
    expect(await ctx.db.select().from(cinemaDownloadJobEvents)).toMatchObject([
      { jobId: job.id, kind: 'requested' },
    ])
  })

  it('crosses into the first episode of the next season', async () => {
    const episodeId = await addEpisodeToLibrary(1, 5)
    await play(alice, episodeId)
    await waitForJob(2, 1)
  })

  it('queues nothing after the last aired episode', async () => {
    const episodeId = await addEpisodeToLibrary(2, 2)
    await play(alice, episodeId)
    expect(await queueNextEpisode(ctx, alice.id, episodeId)).toBeNull()
    expect(await jobs()).toHaveLength(0)
  })

  it('queues nothing when the next episode is already in the library', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    await addEpisodeToLibrary(1, 5)
    await play(alice, episodeId)
    expect(await queueNextEpisode(ctx, alice.id, episodeId)).toBeNull()
    expect(await jobs()).toHaveLength(0)
  })

  it('refuses quietly when the library is full and playback still works', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    // The one 1024-byte file fills a 1024-byte cap exactly.
    await setSharedLibraryCapBytes(ctx.db, 'cinema', 1024n)
    const playback = await play(alice, episodeId)
    expect(playback.sources).not.toHaveLength(0)
    expect(await queueNextEpisode(ctx, alice.id, episodeId)).toBeNull()
    expect(await jobs()).toHaveLength(0)
  })

  it('queues nothing while every source is off', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    await setSourceEnabled(ctx.db, sourceId, false)
    await play(alice, episodeId)
    expect(await queueNextEpisode(ctx, alice.id, episodeId)).toBeNull()
    expect(await jobs()).toHaveLength(0)
  })

  it('raises a low job to medium and adds the viewer to it', async () => {
    // Bob's season request queues S1E1 high, S1E2 medium, and the rest low.
    await sourcesClient(bob).requestTitle({
      target: {
        target: {
          case: 'season',
          value: { tmdbSeriesId: SERIES_TMDB_ID, seasonNumber: 1 },
        },
      },
    })
    const episodeId = await addEpisodeToLibrary(1, 4)
    await play(alice, episodeId)

    await vi.waitFor(async () => {
      const job = await waitForJob(1, 5)
      expect(job.priority).toBe('medium')
    })
    expect(await jobs()).toHaveLength(5)
    expect(await statusOf(alice, 1, 5)).toBe(RequestStatus.REQUESTED)
  })
})
