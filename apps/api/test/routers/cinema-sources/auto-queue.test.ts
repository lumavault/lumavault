import { randomUUID } from 'node:crypto'
import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CatalogKind,
  CinemaService,
  type Series,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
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
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobEvents,
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { iamObjectClaims, iamSharedLibraryCaps } from '#/db/schemas/iam.js'
import {
  createTmdbClient,
  type TmdbEpisodeDetails,
  type TmdbSeasonDetails,
} from '#/lib/tmdb/index.js'
import { queueNextEpisodes } from '#/routers/cinema-sources/auto-queue.js'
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
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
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

// Playback queues the next episodes in the background without waiting. Spy on it so each test
// can wait for those runs, or one can still be writing when the next test clears the tables.
vi.mock('#/routers/cinema-sources/auto-queue.js', { spy: true })

const SERIES_TMDB_ID = 1396
const AIRED = '2008-01-20'
const UNAIRED = '2999-01-01'
const UNAIRED_RELEASE = new Date('2998-12-31T00:00:00Z')

// Season 1 has five aired episodes; season 2 has two aired and two unaired; season 3 has one
// with no date.
const SEASONS: Record<number, (string | null)[]> = {
  1: [AIRED, AIRED, AIRED, AIRED, AIRED],
  2: [AIRED, AIRED, UNAIRED, UNAIRED],
  3: [null],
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

// Waits for the given number of jobs queued in the background after a playback reply.
async function waitForJobCount(count: number) {
  return vi.waitFor(async () => {
    const all = await jobs()
    expect(all).toHaveLength(count)
    return all
  })
}

function episodeTarget(seasonNumber: number, episodeNumber: number) {
  return {
    target: {
      case: 'episode' as const,
      value: { tmdbSeriesId: SERIES_TMDB_ID, seasonNumber, episodeNumber },
    },
  }
}

// The caller's Requests page entries as SxEy labels with their auto-queued flag.
async function myAutoQueued(account: TestUser) {
  const { requests } = await sourcesClient(account).listMyRequests({})
  return Object.fromEntries(
    requests.map((r) => {
      const ep = r.target!.target.value as {
        seasonNumber: number
        episodeNumber: number
      }
      return [`S${ep.seasonNumber}E${ep.episodeNumber}`, r.autoQueued]
    }),
  )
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
  const runs = vi.mocked(queueNextEpisodes).mock.results.map((r) => r.value)
  vi.mocked(queueNextEpisodes).mockClear()
  await Promise.allSettled(runs)
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaTitleAudio)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(iamSharedLibraryCaps)
  await setSourceEnabled(ctx.db, sourceId, true)
})

describe('queueing the next episodes on playback', () => {
  it('auto-queues the next three episodes for the viewer who pressed play', async () => {
    const episodeId = await addEpisodeToLibrary(1, 1)
    await play(alice, episodeId)

    const queued = await waitForJobCount(3)
    const byEpisode = Object.fromEntries(
      queued.map((j) => [`S${j.seasonNumber}E${j.episodeNumber}`, j]),
    )
    expect(byEpisode).toMatchObject({
      S1E2: { priority: 'medium', mode: 'when_ready', status: 'queued' },
      S1E3: { priority: 'low', mode: 'when_ready', status: 'queued' },
      S1E4: { priority: 'low', mode: 'when_ready', status: 'queued' },
    })
    const requests = await ctx.db.select().from(cinemaRequests)
    expect(requests).toHaveLength(3)
    expect(requests.every((r) => r.userId === alice.id && r.autoQueued)).toBe(
      true,
    )
    expect(await statusOf(alice, 1, 2)).toBe(RequestStatus.REQUESTED)
    expect(await statusOf(bob, 1, 2)).toBe(RequestStatus.NOT_REQUESTED)
    expect(await myAutoQueued(alice)).toEqual({
      S1E2: true,
      S1E3: true,
      S1E4: true,
    })
    const { requests: mine } = await sourcesClient(alice).listMyRequests({})
    expect(mine.every((r) => r.mode === RequestMode.WHEN_READY)).toBe(true)
  })

  it("uses the show's main audio language, whoever chose it", async () => {
    await sourcesClient(alice).requestTitle({
      target: episodeTarget(1, 1),
      audioLanguage: 'hi',
      whenAudioMissing: MissingAudio.STOP,
    })
    const episodeId = await addEpisodeToLibrary(1, 4)

    await play(bob, episodeId)
    // Only the language belongs to the show. Alice's choice to stop stays with her request.
    expect(await waitForJob(1, 5)).toMatchObject({
      audioLanguage: 'hi',
      whenAudioMissing: 'fall_back_to_english',
    })
  })

  it('uses the original language when the show has no main audio language', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    await play(alice, episodeId)
    expect(await waitForJob(1, 5)).toMatchObject({ audioLanguage: null })
  })

  it('keeps asking for the chosen audio after a job fell back to English', async () => {
    await sourcesClient(alice).requestTitle({
      target: episodeTarget(1, 1),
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

  it('queues each job and request once when the episode is played again', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    await play(alice, episodeId)
    await waitForJobCount(3)

    await play(alice, episodeId)
    expect(await queueNextEpisodes(ctx, alice.id, episodeId)).toEqual([])
    expect(await jobs()).toHaveLength(3)
    expect(await ctx.db.select().from(cinemaRequests)).toHaveLength(3)
    const events = await ctx.db.select().from(cinemaDownloadJobEvents)
    expect(events.map((e) => e.kind)).toEqual([
      'requested',
      'requested',
      'requested',
    ])
  })

  it('crosses into the next season and counts the unaired episode toward the three', async () => {
    const episodeId = await addEpisodeToLibrary(1, 5)
    const rows = await queueNextEpisodes(ctx, alice.id, episodeId)
    expect(
      rows.map((j) => [j.seasonNumber, j.episodeNumber, j.priority]),
    ).toEqual([
      [2, 1, 'medium'],
      [2, 2, 'low'],
      [2, 3, 'low'],
    ])
    expect(rows[2]).toMatchObject({
      status: 'queued',
      mode: 'when_ready',
      releaseAt: UNAIRED_RELEASE,
    })
  })

  it('queues only the next unaired episode after the last aired one', async () => {
    const episodeId = await addEpisodeToLibrary(2, 2)
    await play(alice, episodeId)

    expect(await waitForJob(2, 3)).toMatchObject({
      priority: 'medium',
      status: 'queued',
      releaseAt: UNAIRED_RELEASE,
      nextRankAt: UNAIRED_RELEASE,
    })
    await queueNextEpisodes(ctx, alice.id, episodeId)
    expect(await jobs()).toHaveLength(1)
    expect(await myAutoQueued(alice)).toEqual({ S2E3: true })
  })

  it('queues nothing when the next episode has no air date', async () => {
    const episodeId = await addEpisodeToLibrary(2, 4)
    await play(alice, episodeId)
    expect(await queueNextEpisodes(ctx, alice.id, episodeId)).toEqual([])
    expect(await jobs()).toHaveLength(0)
  })

  it('queues nothing when TMDB lists no next episode', async () => {
    const episodeId = await addEpisodeToLibrary(3, 1)
    await play(alice, episodeId)
    expect(await queueNextEpisodes(ctx, alice.id, episodeId)).toEqual([])
    expect(await jobs()).toHaveLength(0)
  })

  it('skips episodes already in the library, and the first one left is medium', async () => {
    const episodeId = await addEpisodeToLibrary(1, 3)
    await addEpisodeToLibrary(1, 4)
    const rows = await queueNextEpisodes(ctx, alice.id, episodeId)
    expect(
      rows.map((j) => [j.seasonNumber, j.episodeNumber, j.priority]),
    ).toEqual([
      [1, 5, 'medium'],
      [2, 1, 'low'],
    ])
  })

  it('queues nothing when the next episodes are all in the library', async () => {
    const episodeId = await addEpisodeToLibrary(1, 1)
    await addEpisodeToLibrary(1, 2)
    await addEpisodeToLibrary(1, 3)
    await addEpisodeToLibrary(1, 4)
    await play(alice, episodeId)
    expect(await queueNextEpisodes(ctx, alice.id, episodeId)).toEqual([])
    expect(await jobs()).toHaveLength(0)
  })

  it('refuses quietly when the library is full and playback still works', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    // The one 1024-byte file fills a 1024-byte cap exactly.
    await setSharedLibraryCapBytes(ctx.db, 'cinema', 1024n)
    const playback = await play(alice, episodeId)
    expect(playback.sources).not.toHaveLength(0)
    expect(await queueNextEpisodes(ctx, alice.id, episodeId)).toEqual([])
    expect(await jobs()).toHaveLength(0)
  })

  it('queues nothing while every source is off', async () => {
    const episodeId = await addEpisodeToLibrary(1, 4)
    await setSourceEnabled(ctx.db, sourceId, false)
    await play(alice, episodeId)
    expect(await queueNextEpisodes(ctx, alice.id, episodeId)).toEqual([])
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
    // S1E5 joined, S2E1 and S2E2 queued new.
    await waitForJobCount(7)
    expect(await statusOf(alice, 1, 5)).toBe(RequestStatus.REQUESTED)
  })
})

describe('auto-queued requests', () => {
  it('becomes the viewer’s own request when they ask for the episode', async () => {
    const episodeId = await addEpisodeToLibrary(1, 1)
    await queueNextEpisodes(ctx, alice.id, episodeId)

    // Asking for S1E2 also queues S1E3 alongside it, which stays auto-queued.
    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 2) })
    expect(await myAutoQueued(alice)).toEqual({
      S1E2: false,
      S1E3: true,
      S1E4: true,
    })
    expect(await waitForJob(1, 2)).toMatchObject({ priority: 'high' })
  })

  it('never relabels a request the viewer made themselves', async () => {
    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 2) })
    const episodeId = await addEpisodeToLibrary(1, 1)
    await queueNextEpisodes(ctx, alice.id, episodeId)
    expect(await myAutoQueued(alice)).toEqual({
      S1E2: false,
      S1E3: true,
      S1E4: true,
    })
  })

  it('labels the episode the request queues alongside the one asked for', async () => {
    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 1) })
    expect(await myAutoQueued(alice)).toEqual({ S1E1: false, S1E2: true })
  })

  it('keeps the label on the series page until the viewer finishes the episode', async () => {
    const played = await addEpisodeToLibrary(1, 1)
    await queueNextEpisodes(ctx, alice.id, played)
    // S1E2 arrives in the library and Alice watches part of it.
    const arrived = await addEpisodeToLibrary(1, 2)
    await ctx.db.insert(cinemaWatchProgress).values({
      userId: alice.id,
      episodeId: arrived,
      positionMs: 60_000n,
      durationMs: 2_700_000n,
    })

    const season = async (account: TestUser) => {
      const res = await cinemaClient(account).getTitleSeason({
        tmdbSeriesId: SERIES_TMDB_ID,
        seasonNumber: 1,
      })
      return res.episodes.map((e) => e.autoQueued)
    }
    // GetTitle lists only the stored episodes, S1E1 and S1E2.
    const title = async () => {
      const res = await cinemaClient(alice).getTitle({
        title: {
          case: 'tmdb',
          value: { kind: CatalogKind.SERIES, tmdbId: SERIES_TMDB_ID },
        },
      })
      const series = res.title.value as Series
      return series.seasons.flatMap((s) => s.episodes.map((e) => e.autoQueued))
    }
    expect(await season(alice)).toEqual([false, true, true, true, false])
    expect(await season(bob)).toEqual([false, false, false, false, false])
    expect(await title()).toEqual([false, true])

    await ctx.db
      .update(cinemaWatchProgress)
      .set({ finished: true })
      .where(eq(cinemaWatchProgress.episodeId, arrived))
    expect(await season(alice)).toEqual([false, false, true, true, false])
    expect(await title()).toEqual([false, false])
    expect((await myAutoQueued(alice)).S1E2).toBe(false)
  })

  it('drops the label when the episode’s job ends without a file', async () => {
    const played = await addEpisodeToLibrary(1, 1)
    await queueNextEpisodes(ctx, alice.id, played)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'unavailable' })
      .where(eq(cinemaDownloadJobs.episodeNumber, 3))

    const res = await cinemaClient(alice).getTitleSeason({
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 1,
    })
    expect(res.episodes.map((e) => e.autoQueued)).toEqual([
      false,
      true,
      false,
      true,
      false,
    ])
  })
})
