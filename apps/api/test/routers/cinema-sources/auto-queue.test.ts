import { randomUUID } from 'node:crypto'
import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CatalogKind,
  CinemaService,
  type Movie,
  type Series,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  RequestMode,
  RequestStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { HOUSEHOLD_OWNER_ROLE, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { queueOrder } from '#/data/cinema/download-job/get-download-job.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { setSourceEnabled } from '#/data/cinema/source/update-source.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { setSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/update-shared-library-cap.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { cinemaSkippedEpisodes } from '#/db/schemas/cinema/auto-queue.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import {
  cinemaDownloadJobEvents,
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { iamObjectClaims, iamSharedLibraryCaps } from '#/db/schemas/iam.js'
import {
  createTmdbClient,
  TmdbError,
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
// A show whose first season has one episode, and one with only specials.
const SHORT_SERIES_TMDB_ID = 2000
const SPECIALS_SERIES_TMDB_ID = 3000
// A show airing its third season with a fourth announced, and one airing with an undated episode.
const AIRING_SERIES_TMDB_ID = 4000
const UNDATED_SERIES_TMDB_ID = 5000
const SERIES_SEASONS: Record<number, Record<number, (string | null)[]>> = {
  [SERIES_TMDB_ID]: SEASONS,
  [SHORT_SERIES_TMDB_ID]: { 1: [AIRED], 2: [AIRED, AIRED, AIRED] },
  [SPECIALS_SERIES_TMDB_ID]: { 0: [AIRED, AIRED] },
  [AIRING_SERIES_TMDB_ID]: {
    1: [AIRED, AIRED, AIRED, AIRED],
    2: [AIRED, AIRED, AIRED, AIRED, AIRED],
    3: [AIRED, AIRED, UNAIRED, UNAIRED],
    4: [UNAIRED],
  },
  [UNDATED_SERIES_TMDB_ID]: { 1: [AIRED, null, UNAIRED, UNAIRED] },
}
const MOVIE_TMDB_ID = 603
const UNRELEASED_MOVIE_TMDB_ID = 604
// TMDB fails every lookup of this movie.
const TMDB_DOWN_MOVIE_TMDB_ID = 605
const MOVIE_RELEASE_DATES: Record<number, string> = {
  [MOVIE_TMDB_ID]: '1999-03-31',
  [UNRELEASED_MOVIE_TMDB_ID]: UNAIRED,
}

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser
let admin: TestUser
let sourceId: string

function episodes(
  seasonNumber: number,
  seasons: Record<number, (string | null)[]> = SEASONS,
): TmdbEpisodeDetails[] {
  return (seasons[seasonNumber] ?? []).map((airDate, i) => ({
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
  tmdbSeriesId = SERIES_TMDB_ID,
): Promise<string> {
  const [series] = await ctx.db
    .insert(cinemaSeries)
    .values({ tmdbId: tmdbSeriesId, title: 'Breaking Bad', overview: '' })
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
      const seasons = SERIES_SEASONS[id]
      return seasons
        ? {
            tmdbId: id,
            title: 'Breaking Bad',
            overview: '',
            firstAirYear: 2008,
            status: null,
            nextEpisodeToAir: null,
            posterPath: null,
            backdropPath: null,
            originalLanguage: null,
            seasons: Object.keys(seasons).map((n) => ({
              seasonNumber: Number(n),
              name: `Season ${n}`,
              episodeCount: seasons[Number(n)]!.length,
              airDate: AIRED,
            })),
          }
        : null
    },
    async getSeason(
      id: number,
      seasonNumber: number,
    ): Promise<TmdbSeasonDetails | null> {
      const seasons = SERIES_SEASONS[id]
      return seasons?.[seasonNumber]
        ? {
            tmdbSeriesId: id,
            seasonNumber,
            episodes: episodes(seasonNumber, seasons),
          }
        : null
    },
    async getMovie(id: number) {
      if (id === TMDB_DOWN_MOVIE_TMDB_ID) {
        throw new TmdbError('unavailable', 'TMDB is down')
      }
      const releaseDate = MOVIE_RELEASE_DATES[id]
      return releaseDate
        ? {
            tmdbId: id,
            title: 'The Matrix',
            overview: '',
            releaseYear: Number(releaseDate.slice(0, 4)),
            releaseDate,
            runtimeMinutes: 136,
            posterPath: null,
            backdropPath: null,
            originalLanguage: 'en',
          }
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
  admin = await signUp(ctx, 'admin@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, admin.id))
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
  await ctx.db.delete(cinemaSkippedEpisodes)
  await ctx.db.delete(cinemaMyList)
  await ctx.db.delete(cinemaTitleAudio)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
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
    })
    const episodeId = await addEpisodeToLibrary(1, 4)

    await play(bob, episodeId)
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

describe('cancelled episodes', () => {
  // The episodes auto-queued for the viewer when they play S1E3, as SxEy labels.
  async function queuedAfterE3(account: TestUser, episodeId: string) {
    const rows = await queueNextEpisodes(ctx, account.id, episodeId)
    return rows.map((r) => `S${r.seasonNumber}E${r.episodeNumber}`)
  }

  async function cancelMine(account: TestUser, episodeNumber: number) {
    const { requests } = await sourcesClient(account).listMyRequests({})
    const mine = requests.find((r) =>
      r.displayTitle.endsWith(`S01E0${episodeNumber}`),
    )
    await sourcesClient(account).cancelMyRequest({ requestId: mine!.id })
  }

  it('stay out of auto-queue for the viewer who cancelled, not for others', async () => {
    const episodeId = await addEpisodeToLibrary(1, 3)
    await queuedAfterE3(alice, episodeId)
    await cancelMine(alice, 4)

    // S1E5 is now her next one, so it is raised to medium. Nothing further takes the free place.
    expect(await queuedAfterE3(alice, episodeId)).toEqual(['S1E5'])
    expect((await waitForJob(1, 5)).priority).toBe('medium')
    expect(await queuedAfterE3(bob, episodeId)).toEqual([
      'S1E4',
      'S1E5',
      'S2E1',
    ])
    // His job for it is not joined for her either.
    expect(await queuedAfterE3(alice, episodeId)).toEqual([])
    expect(await myAutoQueued(alice)).toEqual({ S1E5: true, S2E1: true })
  })

  it('stay out of auto-queue for everyone after a Super-Admin cancels', async () => {
    const episodeId = await addEpisodeToLibrary(1, 3)
    await queuedAfterE3(alice, episodeId)
    const job = await waitForJob(1, 4)
    await sourcesClient(admin).cancelDownloadJob({ jobId: job.id })

    expect(await queuedAfterE3(alice, episodeId)).toEqual(['S1E5'])
    expect(await queuedAfterE3(bob, episodeId)).toEqual(['S1E5', 'S2E1'])
  })

  it('stay out of a My List save', async () => {
    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 2) })
    await cancelMine(alice, 2)
    await cinemaClient(alice).addToMyList({
      title: { kind: CatalogKind.SERIES, tmdbId: SERIES_TMDB_ID },
    })
    expect(Object.keys(await myAutoQueued(alice))).not.toContain('S1E2')
    expect(Object.keys(await myAutoQueued(alice))).toContain('S1E1')
  })

  it('are not queued alongside a request for the episode before', async () => {
    const episodeId = await addEpisodeToLibrary(1, 3)
    await queuedAfterE3(alice, episodeId)
    await cancelMine(alice, 5)
    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 4) })
    expect(await myAutoQueued(alice)).toEqual({ S1E4: false, S2E1: true })
  })

  it('come back once the viewer requests the episode again', async () => {
    const episodeId = await addEpisodeToLibrary(1, 3)
    await queuedAfterE3(alice, episodeId)
    await cancelMine(alice, 4)
    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 4) })
    expect(await myAutoQueued(alice)).toMatchObject({ S1E4: false })

    // With that job gone, auto-queue may queue it again.
    await ctx.db.delete(cinemaDownloadJobs)
    expect(await queuedAfterE3(alice, episodeId)).toContain('S1E4')
  })

  it("still take a viewer's own request after a Super-Admin's cancel, which stays", async () => {
    const episodeId = await addEpisodeToLibrary(1, 3)
    await queuedAfterE3(alice, episodeId)
    const job = await waitForJob(1, 4)
    await sourcesClient(admin).cancelDownloadJob({ jobId: job.id })

    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 4) })
    expect(await statusOf(alice, 1, 4)).toBe(RequestStatus.REQUESTED)
    await ctx.db.delete(cinemaDownloadJobs)
    expect(await queuedAfterE3(alice, episodeId)).toEqual(['S1E5', 'S2E1'])
  })

  // A Super-Admin skips S1E4, then Alice requests season 1, which puts her on S1E4 at low,
  // behind S1E1 and S1E2.
  async function requestSeasonAfterSkip() {
    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 4) })
    const job = await waitForJob(1, 4)
    await sourcesClient(admin).cancelDownloadJob({ jobId: job.id })
    await ctx.db.delete(cinemaDownloadJobs)
    await sourcesClient(alice).requestTitle({
      target: {
        target: {
          case: 'season',
          value: { tmdbSeriesId: SERIES_TMDB_ID, seasonNumber: 1 },
        },
      },
    })
    expect((await waitForJob(1, 4)).priority).toBe('low')
  }

  it('stay the next one after playback while the viewer is on their job', async () => {
    const episodeId = await addEpisodeToLibrary(1, 3)
    await requestSeasonAfterSkip()
    expect(await queuedAfterE3(alice, episodeId)).toEqual(['S1E4', 'S2E1'])
    expect((await waitForJob(1, 4)).priority).toBe('medium')
    expect((await waitForJob(1, 5)).priority).toBe('low')
  })

  it('stay the next one after a request while the viewer is on their job', async () => {
    await requestSeasonAfterSkip()
    await sourcesClient(alice).requestTitle({ target: episodeTarget(1, 3) })
    expect((await waitForJob(1, 4)).priority).toBe('medium')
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

describe('queueing a title saved to My List', () => {
  function save(account: TestUser, kind: CatalogKind, tmdbId: number) {
    return cinemaClient(account).addToMyList({ title: { kind, tmdbId } })
  }

  function remove(account: TestUser, kind: CatalogKind, tmdbId: number) {
    return cinemaClient(account).removeFromMyList({ title: { kind, tmdbId } })
  }

  async function queuedEpisodes() {
    return (await jobs())
      .map((j) => `S${j.seasonNumber}E${j.episodeNumber}`)
      .sort()
  }

  // Jobs in the order the downloader claims them.
  async function claimOrder() {
    const rows = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .orderBy(...queueOrder())
    return rows.map((j) => `S${j.seasonNumber}E${j.episodeNumber}`)
  }

  // Adds an episode the viewer watched, with no file, as if eviction removed it.
  async function addWatchedEpisode(
    account: TestUser,
    seasonNumber: number,
    episodeNumber: number,
    updatedAt: Date,
    finished = true,
    tmdbSeriesId = SERIES_TMDB_ID,
  ) {
    const episodeId = await addEpisodeToLibrary(
      seasonNumber,
      episodeNumber,
      tmdbSeriesId,
    )
    await ctx.db
      .delete(cinemaMediaFiles)
      .where(eq(cinemaMediaFiles.episodeId, episodeId))
    await ctx.db.insert(cinemaWatchProgress).values({
      userId: account.id,
      episodeId,
      finished,
      updatedAt,
    })
    return episodeId
  }

  it('queues a released movie for the viewer, low and auto-queued', async () => {
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)

    const queued = await jobs()
    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatchObject({
      tmdbMovieId: MOVIE_TMDB_ID,
      priority: 'low',
      mode: 'when_ready',
      status: 'queued',
      audioLanguage: null,
    })
    const requests = await ctx.db.select().from(cinemaRequests)
    expect(requests).toMatchObject([
      { userId: alice.id, priority: 'low', autoQueued: true },
    ])
  })

  it('saves an unreleased movie and queues nothing', async () => {
    await save(alice, CatalogKind.MOVIE, UNRELEASED_MOVIE_TMDB_ID)
    expect(await jobs()).toHaveLength(0)
    const ids = await cinemaClient(alice).getMyListIds({})
    expect(ids.movieTmdbIds).toEqual([UNRELEASED_MOVIE_TMDB_ID])
  })

  it("queues a show's and its airing season's first three in its main audio", async () => {
    await ctx.db
      .insert(cinemaTitleAudio)
      .values({ kind: 'series', tmdbId: SERIES_TMDB_ID, language: 'hi' })
    await save(alice, CatalogKind.SERIES, SERIES_TMDB_ID)

    const queued = await jobs()
    expect(await queuedEpisodes()).toEqual([
      'S1E1',
      'S1E2',
      'S1E3',
      'S2E1',
      'S2E2',
      'S2E3',
    ])
    expect(
      queued.every(
        (j) =>
          j.priority === 'low' &&
          j.mode === 'when_ready' &&
          j.audioLanguage === 'hi',
      ),
    ).toBe(true)
    expect(await myAutoQueued(alice)).toEqual({
      S1E1: true,
      S1E2: true,
      S1E3: true,
      S2E1: true,
      S2E2: true,
      S2E3: true,
    })
  })

  it('crosses into the next season when the first is short', async () => {
    await save(alice, CatalogKind.SERIES, SHORT_SERIES_TMDB_ID)
    expect(await queuedEpisodes()).toEqual(['S1E1', 'S2E1', 'S2E2'])
  })

  it('queues nothing for a show with only specials', async () => {
    await save(alice, CatalogKind.SERIES, SPECIALS_SERIES_TMDB_ID)
    expect(await jobs()).toHaveLength(0)
  })

  it('also queues the episodes after the one the viewer watched last', async () => {
    await addWatchedEpisode(alice, 1, 2, new Date('2026-01-01'))
    await addWatchedEpisode(alice, 1, 4, new Date('2026-02-01'))

    await save(alice, CatalogKind.SERIES, SERIES_TMDB_ID)
    expect(await queuedEpisodes()).toEqual([
      'S1E1',
      'S1E2',
      'S1E3',
      'S1E5',
      'S2E1',
      'S2E2',
      'S2E3',
    ])
  })

  it('also queues a last episode the viewer stopped partway through', async () => {
    await addWatchedEpisode(alice, 1, 4, new Date('2026-01-01'))
    const episodeId = await addWatchedEpisode(
      alice,
      1,
      5,
      new Date('2026-02-01'),
      false,
    )
    await ctx.db
      .update(cinemaWatchProgress)
      .set({ positionMs: 1_200_000n })
      .where(eq(cinemaWatchProgress.episodeId, episodeId))

    await save(alice, CatalogKind.SERIES, SERIES_TMDB_ID)
    expect(await queuedEpisodes()).toEqual([
      'S1E1',
      'S1E2',
      'S1E3',
      'S1E5',
      'S2E1',
      'S2E2',
      'S2E3',
    ])
  })

  it('ignores an episode the viewer marked unwatched', async () => {
    await addWatchedEpisode(alice, 1, 4, new Date('2026-01-01'))
    // Marking watched then unwatched leaves an unfinished row at position zero.
    await addWatchedEpisode(alice, 1, 1, new Date('2026-02-01'), false)

    await save(alice, CatalogKind.SERIES, SERIES_TMDB_ID)
    expect(await queuedEpisodes()).toEqual([
      'S1E1',
      'S1E2',
      'S1E3',
      'S1E5',
      'S2E1',
      'S2E2',
      'S2E3',
    ])
  })

  it('queues the firsts of each group, then the seconds, then the thirds', async () => {
    await addWatchedEpisode(
      alice,
      2,
      1,
      new Date('2026-01-01'),
      true,
      AIRING_SERIES_TMDB_ID,
    )
    await save(alice, CatalogKind.SERIES, AIRING_SERIES_TMDB_ID)

    expect(await claimOrder()).toEqual([
      'S1E1',
      'S2E2',
      'S3E1',
      'S1E2',
      'S2E3',
      'S3E2',
      'S1E3',
      'S2E4',
      'S3E3',
    ])
    const queued = await jobs()
    expect(queued.every((j) => j.priority === 'low')).toBe(true)
    // The unaired one waits for its release.
    expect(
      queued.find((j) => j.seasonNumber === 3 && j.episodeNumber === 3),
    ).toMatchObject({ releaseAt: UNAIRED_RELEASE })
  })

  it('takes the earliest round for an episode in two groups', async () => {
    await addWatchedEpisode(
      alice,
      2,
      4,
      new Date('2026-01-01'),
      true,
      AIRING_SERIES_TMDB_ID,
    )
    await save(alice, CatalogKind.SERIES, AIRING_SERIES_TMDB_ID)

    expect(await claimOrder()).toEqual([
      'S1E1',
      'S2E5',
      'S3E1',
      'S1E2',
      'S3E2',
      'S1E3',
      'S3E3',
    ])
  })

  it('leaves out an airing episode with no air date', async () => {
    await save(alice, CatalogKind.SERIES, UNDATED_SERIES_TMDB_ID)
    expect(await queuedEpisodes()).toEqual(['S1E1', 'S1E3'])
  })

  it('keeps the save when queueing fails', async () => {
    await save(alice, CatalogKind.MOVIE, TMDB_DOWN_MOVIE_TMDB_ID)
    expect(await jobs()).toHaveLength(0)
    const ids = await cinemaClient(alice).getMyListIds({})
    expect(ids.movieTmdbIds).toEqual([TMDB_DOWN_MOVIE_TMDB_ID])
  })

  it('queues nothing for a movie in the library', async () => {
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix' })
      .returning()
    const objectId = `obj-${randomUUID()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId, app: 'cinema', bytes: 1024n })
    await ctx.db.insert(cinemaMediaFiles).values({
      objectId,
      filename: 'movie.mp4',
      container: 'mp4',
      movieId: movie!.id,
    })

    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    expect(await jobs()).toHaveLength(0)
  })

  it('queues only the episodes a library show lacks', async () => {
    await addEpisodeToLibrary(1, 1, AIRING_SERIES_TMDB_ID)
    await addEpisodeToLibrary(3, 1, AIRING_SERIES_TMDB_ID)
    await save(alice, CatalogKind.SERIES, AIRING_SERIES_TMDB_ID)
    expect(await claimOrder()).toEqual(['S1E2', 'S3E2', 'S1E3', 'S3E3'])
  })

  it('queues only on a new save, and again after a cancel and a fresh save', async () => {
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    const { requests } = await sourcesClient(alice).listMyRequests({})
    await sourcesClient(alice).cancelMyRequest({ requestId: requests[0]!.id })

    // Already on the list, so saving again changes nothing.
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    expect(await ctx.db.select().from(cinemaRequests)).toHaveLength(0)

    await remove(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    expect(await ctx.db.select().from(cinemaRequests)).toMatchObject([
      { userId: alice.id, autoQueued: true },
    ])
  })

  it('leaves the downloads alone when the title is removed', async () => {
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    await remove(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    expect(await jobs()).toMatchObject([{ status: 'queued' }])
  })

  it("never relabels or lowers the viewer's own request", async () => {
    await sourcesClient(alice).requestTitle({
      target: {
        target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID },
      },
    })
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    expect(await ctx.db.select().from(cinemaRequests)).toMatchObject([
      { priority: 'high', autoQueued: false },
    ])
    const events = await ctx.db.select().from(cinemaDownloadJobEvents)
    expect(events.map((e) => e.kind)).toEqual(['requested'])
  })

  it("joins another viewer's job", async () => {
    await save(bob, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    expect(await jobs()).toHaveLength(1)
    expect(await ctx.db.select().from(cinemaRequests)).toHaveLength(2)
  })

  it('saves and queues nothing when the library is full or no source is on', async () => {
    await addEpisodeToLibrary(1, 1)
    await setSharedLibraryCapBytes(ctx.db, 'cinema', 1024n)
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    expect(await jobs()).toHaveLength(0)

    await ctx.db.delete(iamSharedLibraryCaps)
    await setSourceEnabled(ctx.db, sourceId, false)
    await save(alice, CatalogKind.SERIES, SHORT_SERIES_TMDB_ID)
    expect(await jobs()).toHaveLength(0)
    const ids = await cinemaClient(alice).getMyListIds({})
    expect(ids.movieTmdbIds).toEqual([MOVIE_TMDB_ID])
    expect(ids.seriesTmdbIds).toEqual([SHORT_SERIES_TMDB_ID])
  })

  it('labels a saved movie on its library page until the viewer finishes it', async () => {
    await save(alice, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    await save(bob, CatalogKind.MOVIE, MOVIE_TMDB_ID)
    // Bob asks for it himself, so his request is no longer auto-queued.
    await sourcesClient(bob).requestTitle({
      target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
      mode: RequestMode.WHEN_READY,
    })
    // The download finishes and the movie reaches the library.
    await ctx.db.update(cinemaDownloadJobs).set({ status: 'ready' })
    const [movie] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix' })
      .returning()
    const objectId = `obj-${randomUUID()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId, app: 'cinema', bytes: 1024n })
    await ctx.db.insert(cinemaMediaFiles).values({
      objectId,
      filename: 'movie.mp4',
      container: 'mp4',
      movieId: movie!.id,
    })

    const labeled = async (account: TestUser) => {
      const res = await cinemaClient(account).getTitle({
        title: {
          case: 'tmdb',
          value: { kind: CatalogKind.MOVIE, tmdbId: MOVIE_TMDB_ID },
        },
      })
      return (res.title.value as Movie).autoQueued
    }
    expect(await labeled(alice)).toBe(true)
    expect(await labeled(bob)).toBe(false)

    await ctx.db
      .insert(cinemaWatchProgress)
      .values({ userId: alice.id, movieId: movie!.id, finished: true })
    expect(await labeled(alice)).toBe(false)
  })
})
