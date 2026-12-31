import { randomUUID } from 'node:crypto'
import { toJsonString, type MessageInitShape } from '@bufbuild/protobuf'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CinemaSourcesService,
  ListMyRequestsResponseSchema,
  RequestMode,
  RequestStatus,
  ViewerStep,
  WatchRequestStatsResponseSchema,
  type RequestTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { RequestTargetSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { HOUSEHOLD_OWNER_ROLE, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import {
  getDownloadJobById,
  getDownloadJobByIdForUpdate,
  getLeasedDownloadJobForUpdate,
} from '#/data/cinema/download-job/get-download-job-by-id.js'
import {
  claimQueuedDownloadJob,
  lockNextQueuedDownloadJob,
  updateLeasedDownloadJob,
} from '#/data/cinema/download-job/update-download-job.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { setSharedLibraryCapBytes } from '#/data/iam/shared-library-cap/update-shared-library-cap.js'
import type { DbOrTx } from '#/db/index.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaSkippedEpisodes } from '#/db/schemas/cinema/auto-queue.js'
import {
  cinemaDownloadJobEvents,
  cinemaDownloadJobs,
  cinemaRequests,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { iamObjectClaims, iamSharedLibraryCaps } from '#/db/schemas/iam.js'
import type { AddonCandidate, AddonClient } from '#/lib/addons/index.js'
import {
  createTmdbClient,
  type TmdbEpisodeDetails,
  type TmdbSeasonDetails,
} from '#/lib/tmdb/index.js'
import { planRequest } from '#/routers/cinema-sources/request-plan.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import {
  appDataHooks,
  loadModules,
  type ModuleContext,
} from '#/server/modules.js'
import { liveDownloadStats } from '#/services/cinema-sources/index.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { asc, eq, inArray, isNotNull } from 'drizzle-orm'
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

const MOVIE_TMDB_ID = 603
// Movies TMDB knows that are not out yet: one with a future date, one with no date.
const UPCOMING_MOVIE_TMDB_ID = 604
const UNDATED_MOVIE_TMDB_ID = 605
const SERIES_TMDB_ID = 1396
const AIRED = '2008-01-20'
const UNAIRED = '2999-01-01'

// Season 1 has three aired episodes; season 2 has two aired, one unaired, and one with no date.
const SEASONS: Record<number, (string | null)[]> = {
  1: [AIRED, AIRED, AIRED],
  2: [AIRED, AIRED, UNAIRED, null],
}

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser
let outsider: TestUser
let downloader: TestUser

// The one stream the fake add-on offers for any title: a torrent a browser plays directly.
function playableTorrent(label: string): AddonCandidate {
  return {
    source: {
      kind: 'torrent',
      infoHash: label.padEnd(40, '0').slice(0, 40),
      fileIndex: 0,
      trackers: [],
    },
    label,
    filename: null,
    resolution: '1080p',
    releaseType: 'web',
    upscaled: false,
    is3d: false,
    languages: [],
    multiAudio: false,
    titleMatch: true,
    videoCodec: 'h264',
    audioCodec: 'aac',
    container: 'mp4',
    hdr: null,
    sizeBytes: 2_000_000_000,
    sizeScope: 'file',
    seeders: 20,
    packScope: null,
    releaseGroup: null,
    bingeGroup: null,
  }
}

// Streams the fake add-on offers instead of the single Play now torrent, when set.
let offered: AddonCandidate[] | null = null

const fakeAddons: AddonClient = {
  async getManifest() {
    throw new Error('not used')
  },
  async getStreams() {
    return offered ?? [playableTorrent('play-now')]
  },
  async getSeriesEpisodes() {
    return []
  },
}

// A Download pick stored on a job by hand, standing in for the candidate worker.
const WHEN_READY_PICK: StoredCandidate = {
  sourceId: '00000000-0000-4000-8000-000000000001',
  sourceName: 'Test Source',
  streamTitle: 'when-ready',
  transport: 'https',
  httpsUrl: 'https://cdn.example.com/movie.mkv',
}

function episodes(seasonNumber: number): TmdbEpisodeDetails[] {
  return (SEASONS[seasonNumber] ?? []).map((airDate, i) => ({
    tmdbId: seasonNumber * 100 + i + 1,
    episodeNumber: i + 1,
    title: `Episode ${i + 1}`,
    overview: '',
    airDate,
    runtimeMinutes: 45,
    stillPath: `/s${seasonNumber}e${i + 1}.jpg`,
  }))
}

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

const movieTarget: MessageInitShape<typeof RequestTargetSchema> = {
  target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID },
}

function episodeTarget(
  seasonNumber: number,
  episodeNumber: number,
): MessageInitShape<typeof RequestTargetSchema> {
  return {
    target: {
      case: 'episode',
      value: { tmdbSeriesId: SERIES_TMDB_ID, seasonNumber, episodeNumber },
    },
  }
}

function seasonTarget(
  seasonNumber: number,
): MessageInitShape<typeof RequestTargetSchema> {
  return {
    target: {
      case: 'season',
      value: { tmdbSeriesId: SERIES_TMDB_ID, seasonNumber },
    },
  }
}

function request(
  account: TestUser,
  target: RequestTarget | object,
  mode = RequestMode.UNSPECIFIED,
) {
  return sourcesClient(account.headers).requestTitle({
    target: target as RequestTarget,
    mode,
  })
}

function requestNow(account: TestUser, target: RequestTarget | object) {
  return request(account, target, RequestMode.ASAP)
}

async function movieJob() {
  const [row] = await ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.tmdbMovieId, MOVIE_TMDB_ID))
  return row!
}

// Waits for the candidates RequestTitle chooses in the background after replying.
async function waitForCandidates(): Promise<StoredCandidate[]> {
  return vi.waitFor(async () => {
    const { candidates } = await movieJob()
    expect(candidates).not.toBeNull()
    return candidates!
  })
}

// Active episode jobs as "S<season>E<episode>" mapped to their priority.
async function episodeJobPriorities(): Promise<Record<string, string>> {
  const rows = await ctx.db
    .select()
    .from(cinemaDownloadJobs)
    .where(isNotNull(cinemaDownloadJobs.tmdbSeriesId))
  return Object.fromEntries(
    rows.map((r) => [`S${r.seasonNumber}E${r.episodeNumber}`, r.priority]),
  )
}

// Each title ("S<season>E<episode>" or "movie") mapped to who requested it, sorted and comma-joined.
async function requesters(): Promise<Record<string, string>> {
  const names = new Map([
    [alice.id, 'alice'],
    [bob.id, 'bob'],
  ])
  const rows = await ctx.db
    .select({ job: cinemaDownloadJobs, request: cinemaRequests })
    .from(cinemaRequests)
    .innerJoin(
      cinemaDownloadJobs,
      eq(cinemaDownloadJobs.id, cinemaRequests.jobId),
    )
  const byTitle: Record<string, string[]> = {}
  for (const { job, request } of rows) {
    const key = job.tmdbMovieId
      ? 'movie'
      : `S${job.seasonNumber}E${job.episodeNumber}`
    ;(byTitle[key] ??= []).push(names.get(request.userId) ?? request.userId)
  }
  return Object.fromEntries(
    Object.entries(byTitle).map(([k, v]) => [k, v.sort().join(',')]),
  )
}

async function addFile(target: { movieId?: string; episodeId?: string }) {
  const objectId = `obj-${randomUUID()}`
  await ctx.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: 1024n })
  await ctx.db.insert(cinemaMediaFiles).values({
    objectId,
    filename: 'video.mp4',
    container: 'mp4',
    movieId: target.movieId ?? null,
    episodeId: target.episodeId ?? null,
  })
}

async function addMovieToLibrary(): Promise<void> {
  const [movie] = await ctx.db
    .insert(cinemaMovies)
    .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix', overview: '' })
    .returning()
  await addFile({ movieId: movie!.id })
}

async function addEpisodeToLibrary(
  seasonNumber: number,
  episodeNumber: number,
): Promise<void> {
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
  await addFile({ episodeId: episode!.id })
}

async function statusesOf(
  user: TestUser,
  ...episodes: [number, number][]
): Promise<RequestStatus[]> {
  const res = await sourcesClient(user.headers).getRequestStatuses({
    targets: episodes.map(([seasonNumber, episodeNumber]) => ({
      target: {
        case: 'episode' as const,
        value: { tmdbSeriesId: SERIES_TMDB_ID, seasonNumber, episodeNumber },
      },
    })),
  })
  return res.titles.map((t) => t.status)
}

async function movieModeFor(user: TestUser): Promise<RequestMode> {
  const res = await sourcesClient(user.headers).getRequestStatuses({
    targets: [{ target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } }],
  })
  return res.titles[0]!.mode
}

beforeAll(async () => {
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getMovieImdbId(id: number) {
      return id === MOVIE_TMDB_ID ? 'tt0133093' : null
    },
    async getSeriesImdbId(id: number) {
      return id === SERIES_TMDB_ID ? 'tt0903747' : null
    },
    async getMovieOriginalLanguage() {
      return 'en'
    },
    async getSeriesOriginalLanguage() {
      return 'en'
    },
    async getMovie(id: number) {
      const releaseDate = {
        [MOVIE_TMDB_ID]: '1999-03-31',
        [UPCOMING_MOVIE_TMDB_ID]: UNAIRED,
        [UNDATED_MOVIE_TMDB_ID]: null,
      }[id]
      return releaseDate !== undefined
        ? {
            tmdbId: id,
            title: 'The Matrix',
            overview: '',
            releaseYear: 1999,
            releaseDate,
            runtimeMinutes: 136,
            posterPath: '/matrix-poster.jpg',
            backdropPath: null,
            originalLanguage: null,
          }
        : null
    },
    async getSeries(id: number) {
      return id === SERIES_TMDB_ID
        ? {
            tmdbId: id,
            title: 'Breaking Bad',
            overview: '',
            firstAirYear: 2008,
            status: null,
            nextEpisodeToAir: null,
            posterPath: '/bb-poster.jpg',
            backdropPath: null,
            originalLanguage: null,
            seasons: Object.keys(SEASONS)
              .map(Number)
              .reverse()
              .map((n) => ({
                seasonNumber: n,
                name: `Season ${n}`,
                episodeCount: SEASONS[n]!.length,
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
        ? {
            tmdbSeriesId: id,
            seasonNumber,
            episodes: episodes(seasonNumber).reverse(),
          }
        : null
    },
  }

  database = await createTestDatabase()
  const modules = await loadModules()
  ctx = createTestContext(database, {
    tmdb,
    addons: fakeAddons,
    apps: appDataHooks(modules),
  })
  app = createApp(ctx, modules)
  await createSource(ctx.db, {
    manifestUrl: 'https://addon.example/manifest.json',
    name: 'Test Source',
  })

  alice = await makeCinemaViewer('alice@example.com')
  bob = await makeCinemaViewer('bob@example.com')
  outsider = await signUp(ctx, 'outsider@example.com')
  downloader = await signUp(ctx, 'downloader@example.com')
  await ctx.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, downloader.id))
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  offered = null
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaSkippedEpisodes)
  await ctx.db.delete(cinemaTitleAudio)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(iamSharedLibraryCaps)
})

describe('RequestTitle', () => {
  it('lets two viewers requesting the same movie share one job', async () => {
    const first = await request(alice, movieTarget)
    const second = await request(bob, movieTarget)

    expect(first.titles.map((t) => t.status)).toEqual([RequestStatus.REQUESTED])
    expect(second.titles.map((t) => t.status)).toEqual([
      RequestStatus.REQUESTED,
    ])
    const jobs = await ctx.db.select().from(cinemaDownloadJobs)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      tmdbMovieId: MOVIE_TMDB_ID,
      displayTitle: 'The Matrix',
      priority: 'high',
      status: 'queued',
    })
    const requests = await ctx.db.select().from(cinemaRequests)
    expect(requests.map((r) => r.userId).sort()).toEqual(
      [alice.id, bob.id].sort(),
    )
    expect(new Set(requests.map((r) => r.jobId))).toEqual(
      new Set([jobs[0]!.id]),
    )
  })

  it('shares one job when two viewers request the same movie at once', async () => {
    await Promise.all([request(alice, movieTarget), request(bob, movieTarget)])
    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(1)
    expect(await ctx.db.select().from(cinemaRequests)).toHaveLength(2)
  })

  it('keeps one request per viewer when asked twice', async () => {
    await request(alice, movieTarget)
    await request(alice, movieTarget)
    expect(await ctx.db.select().from(cinemaRequests)).toHaveLength(1)
  })

  it('queues an episode high and the next episode medium', async () => {
    const res = await request(alice, episodeTarget(1, 2))
    // The reply lists the queued next episode too, since it is the viewer's request as well.
    expect(res.titles.map((t) => t.target?.target.value)).toMatchObject([
      { seasonNumber: 1, episodeNumber: 2 },
      { seasonNumber: 1, episodeNumber: 3 },
    ])
    expect(res.titles.map((t) => t.status)).toEqual([
      RequestStatus.REQUESTED,
      RequestStatus.REQUESTED,
    ])
    expect(await episodeJobPriorities()).toEqual({
      S1E2: 'high',
      S1E3: 'medium',
    })
    expect(await requesters()).toEqual({ S1E2: 'alice', S1E3: 'alice' })
    const [job] = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.episodeNumber, 2))
    expect(job!.displayTitle).toBe('Breaking Bad S01E02')
  })

  it('logs who started each job and who joined it, with the mode asked for', async () => {
    await request(alice, episodeTarget(1, 2))
    await requestNow(bob, episodeTarget(1, 2))
    const rows = await ctx.db
      .select({
        episode: cinemaDownloadJobs.episodeNumber,
        kind: cinemaDownloadJobEvents.kind,
        userId: cinemaDownloadJobEvents.userId,
        details: cinemaDownloadJobEvents.details,
      })
      .from(cinemaDownloadJobEvents)
      .innerJoin(
        cinemaDownloadJobs,
        eq(cinemaDownloadJobs.id, cinemaDownloadJobEvents.jobId),
      )
      .where(inArray(cinemaDownloadJobEvents.kind, ['requested', 'joined']))
      .orderBy(asc(cinemaDownloadJobEvents.id))
    // Details are stored as proto JSON, which leaves out default values.
    expect(rows).toEqual([
      {
        episode: 2,
        kind: 'requested',
        userId: alice.id,
        details: {
          mode: 'REQUEST_MODE_WHEN_READY',
          priority: 'REQUEST_PRIORITY_HIGH',
        },
      },
      {
        episode: 3,
        kind: 'requested',
        userId: alice.id,
        details: {
          mode: 'REQUEST_MODE_WHEN_READY',
          priority: 'REQUEST_PRIORITY_MEDIUM',
        },
      },
      {
        episode: 2,
        kind: 'joined',
        userId: bob.id,
        details: {
          mode: 'REQUEST_MODE_ASAP',
          priority: 'REQUEST_PRIORITY_HIGH',
        },
      },
      {
        episode: 3,
        kind: 'joined',
        userId: bob.id,
        details: {
          mode: 'REQUEST_MODE_WHEN_READY',
          priority: 'REQUEST_PRIORITY_MEDIUM',
        },
      },
    ])
  })

  it('crosses into the next season after a season finale', async () => {
    await request(alice, episodeTarget(1, 3))
    expect(await episodeJobPriorities()).toEqual({
      S1E3: 'high',
      S2E1: 'medium',
    })
  })

  it('does not queue a next episode that has not aired', async () => {
    await request(alice, episodeTarget(2, 2))
    expect(await episodeJobPriorities()).toEqual({ S2E2: 'high' })
  })

  it('still queues an unaired episode asked for directly', async () => {
    await request(alice, episodeTarget(2, 3))
    expect(await episodeJobPriorities()).toEqual({ S2E3: 'high' })
  })

  it('makes an unaired episode wait until the day before its air date', async () => {
    await request(alice, episodeTarget(2, 3))
    const [row] = await ctx.db.select().from(cinemaDownloadJobs)
    const release = new Date('2998-12-31T00:00:00Z')
    expect(row).toMatchObject({
      status: 'queued',
      mode: 'when_ready',
      releaseAt: release,
      nextRankAt: release,
    })
  })

  it('saves the release time of an aired episode too', async () => {
    await request(alice, episodeTarget(1, 1))
    const rows = await ctx.db.select().from(cinemaDownloadJobs)
    expect(rows.map((r) => r.releaseAt)).toEqual([
      new Date('2008-01-19T00:00:00Z'),
      new Date('2008-01-19T00:00:00Z'),
    ])
  })

  it('counts an episode as aired from the day before its air date', async () => {
    const target = {
      kind: 'season' as const,
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 2,
    }
    const release = new Date('2998-12-31T00:00:00Z')
    const plannedAt = async (now: Date) =>
      (await planRequest(ctx, target, alice.id, 'when_ready', now)).map(
        (j) => j.target.kind === 'episode' && j.target.episodeNumber,
      )
    expect(await plannedAt(new Date(release.getTime() - 1))).toEqual([1, 2])
    expect(await plannedAt(release)).toEqual([1, 2, 3])
  })

  it('refuses a movie that is not out yet, or has no release date', async () => {
    for (const id of [UPCOMING_MOVIE_TMDB_ID, UNDATED_MOVIE_TMDB_ID]) {
      const target = { target: { case: 'tmdbMovieId', value: id } }
      expect(await codeOf(request(alice, target))).toBe(Code.FailedPrecondition)
      expect(await codeOf(requestNow(alice, target))).toBe(
        Code.FailedPrecondition,
      )
    }
    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(0)
  })

  it('refuses a movie dated tomorrow and plans one dated today', async () => {
    const target = {
      kind: 'movie' as const,
      tmdbMovieId: UPCOMING_MOVIE_TMDB_ID,
    }
    const plan = (now: Date) =>
      codeOf(planRequest(ctx, target, alice.id, 'when_ready', now))
    expect(await plan(new Date('2998-12-31T23:59:59Z'))).toBe(
      Code.FailedPrecondition,
    )
    expect(await plan(new Date('2999-01-01T00:00:00Z'))).toBe('ok')
  })

  it('refuses an episode with no air date and queues nothing', async () => {
    expect(await codeOf(request(alice, episodeTarget(2, 4)))).toBe(
      Code.FailedPrecondition,
    )
    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(0)
  })

  it('queues a season low, with the first episode high and the second medium', async () => {
    const res = await request(alice, seasonTarget(1))
    expect(res.titles).toHaveLength(3)
    expect(await episodeJobPriorities()).toEqual({
      S1E1: 'high',
      S1E2: 'medium',
      S1E3: 'low',
    })
  })

  it('leaves unaired episodes out of a season request', async () => {
    await request(alice, seasonTarget(2))
    expect(await episodeJobPriorities()).toEqual({
      S2E1: 'high',
      S2E2: 'medium',
    })
  })

  it('gives a shared job the highest priority among its requests', async () => {
    await request(alice, seasonTarget(1))
    await request(bob, episodeTarget(1, 3))
    expect(await episodeJobPriorities()).toMatchObject({ S1E3: 'high' })

    // A later low request never lowers a job.
    await request(bob, seasonTarget(1))
    expect(await episodeJobPriorities()).toMatchObject({
      S1E1: 'high',
      S1E2: 'medium',
      S1E3: 'high',
    })
  })

  it("raises a viewer's own request when they ask again at a higher priority", async () => {
    await request(alice, seasonTarget(1))
    await request(alice, episodeTarget(1, 3))
    const [job] = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.episodeNumber, 3))
    const rows = await ctx.db
      .select()
      .from(cinemaRequests)
      .where(eq(cinemaRequests.jobId, job!.id))
    expect(rows.map((r) => r.priority)).toEqual(['high'])
  })

  it('lets a viewer join an auto-queued episode, raising it to high', async () => {
    await request(alice, episodeTarget(1, 2))
    const [before] = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.episodeNumber, 3))

    const res = await request(bob, episodeTarget(1, 3))
    expect(res.titles[0]!.status).toBe(RequestStatus.REQUESTED)
    const [after] = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.episodeNumber, 3))
    expect(after!.id).toBe(before!.id)
    expect(after!.priority).toBe('high')
    expect((await requesters()).S1E3).toBe('alice,bob')
    expect(await statusesOf(bob, [1, 3])).toEqual([RequestStatus.REQUESTED])
    expect(await statusesOf(alice, [1, 3])).toEqual([RequestStatus.REQUESTED])
  })

  it('shows the queued next episode with its download state', async () => {
    await request(alice, episodeTarget(1, 2))
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({
        status: 'downloading',
        downloaderStep: 'downloading',
        downloadedBytes: 420n,
        totalBytes: 1000n,
      })
      .where(eq(cinemaDownloadJobs.episodeNumber, 3))
    const res = await sourcesClient(alice.headers).getRequestStatuses({
      targets: [
        {
          target: {
            case: 'episode',
            value: {
              tmdbSeriesId: SERIES_TMDB_ID,
              seasonNumber: 1,
              episodeNumber: 3,
            },
          },
        },
      ],
    })
    expect(res.titles[0]).toMatchObject({
      status: RequestStatus.PREPARING,
      step: ViewerStep.DOWNLOADING,
      percent: 42,
    })
  })

  it('changes only the priority and mode when asking for a title already queued for you', async () => {
    await request(alice, episodeTarget(1, 2))
    await requestNow(alice, episodeTarget(1, 3))
    const rows = await ctx.db
      .select({ request: cinemaRequests })
      .from(cinemaRequests)
      .innerJoin(
        cinemaDownloadJobs,
        eq(cinemaDownloadJobs.id, cinemaRequests.jobId),
      )
      .where(eq(cinemaDownloadJobs.episodeNumber, 3))
    expect(rows.map((r) => [r.request.priority, r.request.mode])).toEqual([
      ['high', 'asap'],
    ])
    expect(await requesters()).toMatchObject({ S1E3: 'alice' })
  })

  it('starts a new job when the last one was unavailable', async () => {
    await request(alice, movieTarget)
    await ctx.db.update(cinemaDownloadJobs).set({ status: 'unavailable' })
    await request(bob, movieTarget)
    const jobs = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .orderBy(asc(cinemaDownloadJobs.createdAt))
    expect(jobs.map((j) => j.status)).toEqual(['unavailable', 'queued'])
  })

  it('refuses a movie already in the library', async () => {
    await addMovieToLibrary()
    expect(await codeOf(request(alice, movieTarget))).toBe(Code.AlreadyExists)
    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(0)
  })

  it('refuses an episode already in the library', async () => {
    await addEpisodeToLibrary(1, 2)
    expect(await codeOf(request(alice, episodeTarget(1, 2)))).toBe(
      Code.AlreadyExists,
    )
  })

  it('skips in-library episodes when queuing the next one or a season', async () => {
    await addEpisodeToLibrary(1, 1)
    await addEpisodeToLibrary(1, 3)
    await request(alice, episodeTarget(1, 2))
    expect(await episodeJobPriorities()).toEqual({ S1E2: 'high' })

    await ctx.db.delete(cinemaDownloadJobs)
    await request(alice, seasonTarget(1))
    expect(await episodeJobPriorities()).toEqual({ S1E2: 'high' })
  })

  it('refuses a season whose aired episodes are all in the library', async () => {
    await addEpisodeToLibrary(2, 1)
    await addEpisodeToLibrary(2, 2)
    expect(await codeOf(request(alice, seasonTarget(2)))).toBe(
      Code.AlreadyExists,
    )
  })

  it('reports unknown titles as not found', async () => {
    expect(
      await codeOf(
        request(alice, { target: { case: 'tmdbMovieId', value: 999 } }),
      ),
    ).toBe(Code.NotFound)
    expect(await codeOf(request(alice, episodeTarget(1, 9)))).toBe(
      Code.NotFound,
    )
    expect(await codeOf(request(alice, seasonTarget(7)))).toBe(Code.NotFound)
  })

  it('refuses a request while the library is at its cap and accepts it under the cap', async () => {
    // One stored 1024-byte file fills a 1024-byte cap exactly.
    await addEpisodeToLibrary(2, 2)
    await setSharedLibraryCapBytes(ctx.db, 'cinema', 1024n)
    expect(await codeOf(request(alice, movieTarget))).toBe(
      Code.ResourceExhausted,
    )
    expect(await codeOf(request(alice, episodeTarget(1, 1)))).toBe(
      Code.ResourceExhausted,
    )
    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(0)

    await setSharedLibraryCapBytes(ctx.db, 'cinema', 1025n)
    expect(await codeOf(request(alice, movieTarget))).toBe('ok')
    expect(await codeOf(request(alice, episodeTarget(1, 1)))).toBe('ok')
    expect(await requesters()).toEqual({
      movie: 'alice',
      S1E1: 'alice',
      S1E2: 'alice',
    })
  })

  it('never refuses a request when no cap is set', async () => {
    await addEpisodeToLibrary(2, 2)
    expect(await codeOf(request(alice, movieTarget))).toBe('ok')
  })

  it('rejects a missing target and callers without a household', async () => {
    expect(await codeOf(request(alice, {}))).toBe(Code.InvalidArgument)
    expect(await codeOf(request(outsider, movieTarget))).toBe(
      Code.FailedPrecondition,
    )
  })
})

describe('RequestTitle with an audio language', () => {
  function requestInLanguage(
    account: TestUser,
    target: RequestTarget | object,
    audioLanguage: string,
  ) {
    return sourcesClient(account.headers).requestTitle({
      target: target as RequestTarget,
      mode: RequestMode.ASAP,
      audioLanguage,
    })
  }

  async function claimTask() {
    await waitForCandidates()
    const { task } = await sourcesClient(downloader.headers).claimDownloadJob(
      {},
    )
    return task!
  }

  it('creates a job whose task carries the chosen language', async () => {
    await requestInLanguage(alice, movieTarget, 'hi')

    expect(await movieJob()).toMatchObject({
      audioLanguage: 'hi',
      whenAudioMissing: 'fall_back_to_english',
      audioCheck: true,
    })
    expect(await claimTask()).toMatchObject({
      audioLanguage: 'hi',
      checkAudio: true,
    })
  })

  it('carries the original language and falls back to English without a choice', async () => {
    await requestNow(alice, movieTarget)

    expect(await movieJob()).toMatchObject({
      audioLanguage: null,
      whenAudioMissing: 'fall_back_to_english',
    })
    expect(await claimTask()).toMatchObject({
      audioLanguage: 'en',
      checkAudio: true,
    })
  })

  it("keeps the active job's language when a viewer joins with another one", async () => {
    await requestInLanguage(alice, movieTarget, 'hi')
    await requestInLanguage(bob, movieTarget, 'ja')

    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(1)
    expect(await movieJob()).toMatchObject({ audioLanguage: 'hi' })
    expect((await claimTask()).audioLanguage).toBe('hi')
  })

  it('gives the next episode queued with a request the same language', async () => {
    await sourcesClient(alice.headers).requestTitle({
      target: episodeTarget(1, 1) as RequestTarget,
      audioLanguage: 'hi',
    })

    const jobs = await ctx.db.select().from(cinemaDownloadJobs)
    expect(jobs).toHaveLength(2)
    for (const job of jobs) {
      expect(job).toMatchObject({ audioLanguage: 'hi' })
    }
  })

  // The language each episode's job downloads in, as "S<season>E<episode>".
  async function episodeJobLanguages() {
    const rows = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .where(isNotNull(cinemaDownloadJobs.tmdbSeriesId))
    return Object.fromEntries(
      rows.map((r) => [
        `S${r.seasonNumber}E${r.episodeNumber}`,
        r.audioLanguage,
      ]),
    )
  }

  it("uses the first viewer's language for another viewer's later episode", async () => {
    await requestInLanguage(alice, episodeTarget(1, 1), 'hi')
    // Drop the episode queued alongside, so the next request has to queue it itself.
    await ctx.db
      .delete(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.episodeNumber, 2))

    await request(bob, episodeTarget(1, 2))
    expect(await episodeJobLanguages()).toEqual({
      S1E1: 'hi',
      S1E2: 'hi',
      S1E3: 'hi',
    })
  })

  it('saves the language of a season request for the whole show', async () => {
    await sourcesClient(alice.headers).requestTitle({
      target: seasonTarget(1) as RequestTarget,
      audioLanguage: 'hi',
    })
    const { titles } = await request(bob, episodeTarget(2, 1))
    expect(titles.map((t) => t.mainAudioLanguage)).toEqual(['hi', 'hi'])
    expect(await episodeJobLanguages()).toMatchObject({
      S1E1: 'hi',
      S2E1: 'hi',
      S2E2: 'hi',
    })
  })

  it('switches queued episodes to the first language chosen for the show', async () => {
    await request(alice, seasonTarget(1))
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'downloading' })
      .where(eq(cinemaDownloadJobs.episodeNumber, 1))

    await requestInLanguage(bob, episodeTarget(2, 1), 'hi')
    expect(await episodeJobLanguages()).toEqual({
      S1E1: null,
      S1E2: 'hi',
      S1E3: 'hi',
      S2E1: 'hi',
      S2E2: 'hi',
    })

    await requestInLanguage(alice, episodeTarget(2, 1), 'ja')
    expect((await episodeJobLanguages()).S1E2).toBe('hi')
  })

  it('does not replace the saved language when a later request names another', async () => {
    await requestInLanguage(alice, movieTarget, 'hi')
    await ctx.db.delete(cinemaDownloadJobs)

    await requestInLanguage(bob, movieTarget, 'ja')
    expect(await movieJob()).toMatchObject({ audioLanguage: 'hi' })
    expect(await ctx.db.select().from(cinemaTitleAudio)).toMatchObject([
      { kind: 'movie', tmdbId: MOVIE_TMDB_ID, language: 'hi' },
    ])
  })

  it('saves nothing for a request without a language, so a later one can', async () => {
    await requestNow(alice, movieTarget)
    expect(await ctx.db.select().from(cinemaTitleAudio)).toEqual([])
    await ctx.db.delete(cinemaDownloadJobs)

    await requestInLanguage(bob, movieTarget, 'ja')
    expect(await movieJob()).toMatchObject({ audioLanguage: 'ja' })
  })

  it('rejects a language that is not a lowercase ISO 639-1 code', async () => {
    for (const language of ['hin', 'HI', 'pt-BR']) {
      expect(
        await codeOf(requestInLanguage(alice, movieTarget, language)),
      ).toBe(Code.InvalidArgument)
    }
    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(0)
  })
})

describe('RequestTitle with Play now', () => {
  it('chooses candidates at once and is claimed ahead of an older high-priority job', async () => {
    await request(alice, episodeTarget(1, 1))
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ candidates: [WHEN_READY_PICK] })

    const reply = await requestNow(bob, movieTarget)

    expect(reply.titles.map((t) => t.status)).toEqual([RequestStatus.REQUESTED])
    expect((await waitForCandidates()).map((c) => c.streamTitle)).toEqual([
      'play-now',
    ])
    const { task } = await sourcesClient(downloader.headers).claimDownloadJob(
      {},
    )
    expect(task?.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: MOVIE_TMDB_ID,
    })
    expect(task?.race.map((r) => r.candidateIndex)).toEqual([0])
  })

  it('rejects a season and queues nothing', async () => {
    expect(await codeOf(requestNow(alice, seasonTarget(1)))).toBe(
      Code.InvalidArgument,
    )
    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(0)
  })

  it('rejects an unaired episode and queues nothing', async () => {
    expect(await codeOf(requestNow(alice, episodeTarget(2, 3)))).toBe(
      Code.FailedPrecondition,
    )
    expect(await ctx.db.select().from(cinemaDownloadJobs)).toHaveLength(0)
  })

  it('never raises a job still waiting for its release', async () => {
    await request(alice, episodeTarget(1, 1))
    // TMDB moved the air date earlier after the job was queued to wait.
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ releaseAt: new Date('2998-12-31T00:00:00Z') })
      .where(eq(cinemaDownloadJobs.episodeNumber, 1))

    expect(await codeOf(requestNow(bob, episodeTarget(1, 1)))).toBe(
      Code.FailedPrecondition,
    )
    const [row] = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.episodeNumber, 1))
    expect(row).toMatchObject({ mode: 'when_ready', candidates: null })
    expect(await requesters()).toEqual({ S1E1: 'alice', S1E2: 'alice' })
  })

  it('queues the next episode as Download', async () => {
    await requestNow(alice, episodeTarget(1, 1))
    const rows = await ctx.db.select().from(cinemaDownloadJobs)
    expect(
      Object.fromEntries(rows.map((r) => [`E${r.episodeNumber}`, r.mode])),
    ).toEqual({ E1: 'asap', E2: 'when_ready' })
  })

  it('makes a joined queued job Play now and chooses its candidates again', async () => {
    await request(alice, movieTarget)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ candidates: [WHEN_READY_PICK] })

    await requestNow(bob, movieTarget)

    expect((await movieJob()).mode).toBe('asap')
    expect((await waitForCandidates()).map((c) => c.streamTitle)).toEqual([
      'play-now',
    ])
    const modes = await ctx.db
      .select({ userId: cinemaRequests.userId, mode: cinemaRequests.mode })
      .from(cinemaRequests)
    expect(Object.fromEntries(modes.map((m) => [m.userId, m.mode]))).toEqual({
      [alice.id]: 'when_ready',
      [bob.id]: 'asap',
    })
  })

  it('keeps the candidate of a joined downloading job', async () => {
    await request(alice, movieTarget)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ candidates: [WHEN_READY_PICK] })
    await sourcesClient(downloader.headers).claimDownloadJob({})

    await requestNow(bob, movieTarget)

    expect(await movieJob()).toMatchObject({
      mode: 'asap',
      status: 'downloading',
      candidates: [WHEN_READY_PICK],
      raceWinner: 0,
    })
  })

  it("makes a viewer's own Download request Play now when they ask again", async () => {
    await request(alice, movieTarget)
    await requestNow(alice, movieTarget)
    const [row] = await ctx.db.select().from(cinemaRequests)
    expect(row!.mode).toBe('asap')
    await waitForCandidates()
  })
})

describe('GetRequestStatuses', () => {
  it("reports the active job's mode to every viewer on it, Play now once a Download job is raised", async () => {
    expect(await movieModeFor(alice)).toBe(RequestMode.UNSPECIFIED)
    await request(alice, movieTarget)
    expect(await movieModeFor(alice)).toBe(RequestMode.WHEN_READY)

    await requestNow(bob, movieTarget)
    await waitForCandidates()
    expect(await movieModeFor(alice)).toBe(RequestMode.ASAP)
    expect(await movieModeFor(bob)).toBe(RequestMode.ASAP)

    await ctx.db.update(cinemaDownloadJobs).set({ status: 'unavailable' })
    expect(await movieModeFor(alice)).toBe(RequestMode.UNSPECIFIED)
  })

  it('shows an auto-queued next episode as requested', async () => {
    await request(alice, episodeTarget(1, 2))
    expect(await statusesOf(alice, [1, 2], [1, 3])).toEqual([
      RequestStatus.REQUESTED,
      RequestStatus.REQUESTED,
    ])
  })

  it("never shows another viewer's requests", async () => {
    await request(alice, episodeTarget(1, 1))
    await request(bob, episodeTarget(2, 2))
    expect(await statusesOf(alice, [1, 1], [2, 2])).toEqual([
      RequestStatus.REQUESTED,
      RequestStatus.NOT_REQUESTED,
    ])
    expect(await statusesOf(bob, [1, 1], [2, 2])).toEqual([
      RequestStatus.NOT_REQUESTED,
      RequestStatus.REQUESTED,
    ])
  })

  it('tells a viewer with no request that someone else waits for the release', async () => {
    await request(alice, episodeTarget(2, 3))
    const othersWaiting = async (account: TestUser) => {
      const res = await sourcesClient(account.headers).getRequestStatuses({
        targets: [
          {
            target: {
              case: 'episode',
              value: {
                tmdbSeriesId: SERIES_TMDB_ID,
                seasonNumber: 2,
                episodeNumber: 3,
              },
            },
          },
        ],
      })
      const [title] = res.titles
      return { status: title!.status, othersWaiting: title!.othersWaiting }
    }
    expect(await othersWaiting(bob)).toEqual({
      status: RequestStatus.NOT_REQUESTED,
      othersWaiting: true,
    })
    expect(await othersWaiting(alice)).toEqual({
      status: RequestStatus.REQUESTED,
      othersWaiting: false,
    })

    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ releaseAt: new Date(Date.now() - 60_000) })
    expect(await othersWaiting(bob)).toEqual({
      status: RequestStatus.NOT_REQUESTED,
      othersWaiting: false,
    })
  })

  it("reports each title's status in order", async () => {
    await request(bob, episodeTarget(1, 1))
    await request(bob, episodeTarget(1, 2))
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'downloading' })
      .where(eq(cinemaDownloadJobs.episodeNumber, 2))
    await addEpisodeToLibrary(2, 1)
    await request(bob, movieTarget)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'cancelled' })
      .where(eq(cinemaDownloadJobs.tmdbMovieId, MOVIE_TMDB_ID))

    const ep = (seasonNumber: number, episodeNumber: number) => ({
      target: {
        case: 'episode' as const,
        value: { tmdbSeriesId: SERIES_TMDB_ID, seasonNumber, episodeNumber },
      },
    })
    const res = await sourcesClient(bob.headers).getRequestStatuses({
      targets: [
        ep(1, 1),
        ep(1, 2),
        ep(1, 3),
        ep(2, 1),
        { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
      ],
    })
    expect(res.titles.map((t) => t.status)).toEqual([
      RequestStatus.REQUESTED,
      RequestStatus.PREPARING,
      // Queued for bob as the episode after the one he asked for.
      RequestStatus.REQUESTED,
      RequestStatus.READY,
      RequestStatus.CANCELLED,
    ])
    expect(res.titles[3]!.target?.target.value).toMatchObject({
      seasonNumber: 2,
      episodeNumber: 1,
    })
  })

  it('shows a download a Super-Admin cancelled as cancelled, naming them', async () => {
    await request(alice, movieTarget)
    const [job] = await ctx.db.select().from(cinemaDownloadJobs)
    // The downloader account is a Super-Admin.
    await sourcesClient(downloader.headers).cancelDownloadJob({
      jobId: job!.id,
    })

    const statusFor = async (account: TestUser) => {
      const res = await sourcesClient(account.headers).getRequestStatuses({
        targets: [{ target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } }],
      })
      const { status, step, cancelledBy } = res.titles[0]!
      return { status, step, cancelledBy }
    }
    expect(await statusFor(alice)).toEqual({
      status: RequestStatus.CANCELLED,
      step: ViewerStep.CANCELLED,
      cancelledBy: 'downloader',
    })
    // Bob never asked for it, so to him it is untouched.
    expect(await statusFor(bob)).toEqual({
      status: RequestStatus.NOT_REQUESTED,
      step: ViewerStep.UNSPECIFIED,
      cancelledBy: '',
    })
    expect(
      (await myRequests(alice)).map((r) => [r.step, r.cancelledBy]),
    ).toEqual([[ViewerStep.CANCELLED, 'downloader']])
  })

  it('goes back to not requested when a viewer cancels their own request', async () => {
    await request(alice, movieTarget)
    const [mine] = await myRequests(alice)
    await cancel(alice, mine!.id)

    const res = await sourcesClient(alice.headers).getRequestStatuses({
      targets: [{ target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } }],
    })
    expect(res.titles.map((t) => [t.status, t.cancelledBy])).toEqual([
      [RequestStatus.NOT_REQUESTED, ''],
    ])
    expect(await myRequests(alice)).toEqual([])
  })

  it('reads a newer request over an older unavailable job', async () => {
    await request(alice, movieTarget)
    await ctx.db.update(cinemaDownloadJobs).set({ status: 'unavailable' })
    await request(alice, movieTarget)
    const res = await sourcesClient(alice.headers).getRequestStatuses({
      targets: [{ target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } }],
    })
    expect(res.titles.map((t) => t.status)).toEqual([RequestStatus.REQUESTED])
  })

  it('treats a ready job whose file is gone as not requested', async () => {
    await request(alice, movieTarget)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'ready' })
      .where(eq(cinemaDownloadJobs.tmdbMovieId, MOVIE_TMDB_ID))
    const res = await sourcesClient(alice.headers).getRequestStatuses({
      targets: [{ target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } }],
    })
    expect(res.titles.map((t) => t.status)).toEqual([
      RequestStatus.NOT_REQUESTED,
    ])
  })
})

describe('viewer steps on GetRequestStatuses', () => {
  it("names the step and percent of the caller's own request only", async () => {
    await request(alice, movieTarget)
    const movie = async (account: TestUser) => {
      const res = await sourcesClient(account.headers).getRequestStatuses({
        targets: [{ target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } }],
      })
      const [title] = res.titles
      return { step: title!.step, percent: title!.percent }
    }
    const setJob = (changes: Partial<typeof cinemaDownloadJobs.$inferInsert>) =>
      ctx.db.update(cinemaDownloadJobs).set(changes)

    expect(await movie(alice)).toEqual({
      step: ViewerStep.FINDING_A_COPY,
      percent: undefined,
    })
    expect(await movie(bob)).toEqual({
      step: ViewerStep.UNSPECIFIED,
      percent: undefined,
    })

    await setJob({ candidates: [WHEN_READY_PICK] })
    expect((await movie(alice)).step).toBe(ViewerStep.WAITING_IN_LINE)

    // Held in the queue until there is room to start.
    await setJob({ waitReason: 'low_storage', waitingSince: new Date() })
    expect((await movie(alice)).step).toBe(ViewerStep.LOW_STORAGE)
    await setJob({ waitReason: null, waitingSince: null })

    await setJob({
      status: 'downloading',
      downloaderStep: 'downloading',
      downloadedBytes: 420n,
      totalBytes: 1000n,
    })
    expect(await movie(alice)).toEqual({
      step: ViewerStep.DOWNLOADING,
      percent: 42,
    })

    await setJob({ downloaderStep: 'saving' })
    expect(await movie(alice)).toEqual({
      step: ViewerStep.FINISHING_UP,
      percent: undefined,
    })

    // The finished file waits for space and tries again later.
    await setJob({
      waitReason: 'low_storage',
      waitingSince: new Date(),
      notBefore: new Date(Date.now() + 60_000),
    })
    expect(await movie(alice)).toEqual({
      step: ViewerStep.LOW_STORAGE,
      percent: undefined,
    })

    // Ended for lack of space, apart from other ends.
    await setJob({ status: 'unavailable' })
    expect((await movie(alice)).step).toBe(ViewerStep.NO_SPACE)

    await setJob({ status: 'cancelled' })
    expect((await movie(alice)).step).toBe(ViewerStep.CANCELLED)
  })
})

describe('WatchRequestStats', () => {
  const movieStatsTarget = {
    target: { case: 'tmdbMovieId' as const, value: MOVIE_TMDB_ID },
  }

  // A job for the title, requested by the given viewer, created the given minutes ago.
  async function jobFor(
    account: TestUser,
    title: { tmdbMovieId: number } | { episodeNumber: number },
    minutesAgo: number,
    values: Partial<typeof cinemaDownloadJobs.$inferInsert> = {},
  ) {
    const [row] = await ctx.db
      .insert(cinemaDownloadJobs)
      .values({
        ...('tmdbMovieId' in title
          ? title
          : {
              tmdbSeriesId: SERIES_TMDB_ID,
              seasonNumber: 1,
              episodeNumber: title.episodeNumber,
            }),
        displayTitle: 'Title',
        priority: 'high',
        candidates: [WHEN_READY_PICK],
        createdAt: new Date(Date.now() - minutesAgo * 60_000),
        ...values,
      })
      .returning()
    await ctx.db
      .insert(cinemaRequests)
      .values({ userId: account.id, jobId: row!.id, priority: 'high' })
    return row!
  }

  function open(account: TestUser) {
    const abort = new AbortController()
    const stream = sourcesClient(account.headers)
      .watchRequestStats(
        { targets: [movieStatsTarget] },
        { signal: abort.signal },
      )
      [Symbol.asyncIterator]()
    return { stream, close: () => abort.abort() }
  }

  it('carries speed and connected sources but none of the admin-only fields', async () => {
    const leaseToken = randomUUID()
    const leaseExpiresAt = new Date(Date.now() + 60_000)
    const job = await jobFor(alice, { tmdbMovieId: MOVIE_TMDB_ID }, 1, {
      status: 'downloading',
      downloaderStep: 'downloading',
      downloadedBytes: 420n,
      totalBytes: 1000n,
      leaseToken,
      leaseExpiresAt,
    })
    liveDownloadStats.recordJob(
      job.id,
      { leaseToken, leaseExpiresAt },
      {
        stats: {
          bytesPerSecond: 100,
          averageBytesPerSecond: 90,
          secondsLeft: 6,
          swarm: {
            piecesDone: 7,
            piecesTotal: 10,
            connectedSeeders: 4,
            activePeers: 6,
            knownPeers: 50,
            peersShared: true,
          },
        },
        conversion: null,
        copy: null,
        saving: null,
      },
    )
    liveDownloadStats.recordDownloader({
      vpnCountry: 'Iceland',
      vpnServer: 'is-rey-001',
      publicIp: '203.0.113.7',
      diskTotalBytes: 100n,
      diskFreeBytes: 50n,
      diskUnwrittenBytes: 10n,
      diskFloorBytes: 5n,
      slotsInUse: 1,
      slotCount: 6,
      conversionsRunning: 0,
      conversionsWaiting: 0,
      oldestConversionWaitSeconds: 0,
      copyQueue: [],
    })

    const { stream, close } = open(alice)
    try {
      const first = (await stream.next()).value!
      const [title] = first.titles
      expect(title?.step).toBe(ViewerStep.DOWNLOADING)
      expect(title?.percent).toBe(42)
      expect(title?.placeInLine).toBeUndefined()
      expect(title?.live?.bytesPerSecond).toBe(100n)
      expect(title?.live?.secondsLeft).toBe(6)
      expect(title?.live?.connectedSources).toBe(6)
      expect(title?.live?.speedHistory).toBeDefined()

      const json = toJsonString(WatchRequestStatsResponseSchema, first)
      for (const hidden of [
        'seeder',
        'peer',
        'piece',
        'vpn',
        'Iceland',
        'is-rey-001',
        '203.0.113.7',
        'disk',
        'swarm',
        'Test Source',
        'when-ready',
        'cdn.example.com',
      ]) {
        expect(json.toLowerCase()).not.toContain(hidden.toLowerCase())
      }
    } finally {
      close()
    }

    // Another viewer who did not ask for the title sees it as not requested.
    const other = open(bob)
    try {
      const [title] = (await other.stream.next()).value!.titles
      expect(title?.step).toBe(ViewerStep.UNSPECIFIED)
      expect(title?.live).toBeUndefined()
    } finally {
      other.close()
    }
  })

  it('reports place in line, which moves within 5 seconds of the job ahead being claimed', async () => {
    // Still finding a copy, so it counts in line but cannot be claimed yet.
    await jobFor(bob, { episodeNumber: 1 }, 3, { candidates: null })
    const ahead = await jobFor(bob, { episodeNumber: 2 }, 2)
    await jobFor(alice, { tmdbMovieId: MOVIE_TMDB_ID }, 1)

    const { stream, close } = open(alice)
    try {
      const [first] = (await stream.next()).value!.titles
      expect(first?.step).toBe(ViewerStep.WAITING_IN_LINE)
      expect(first?.placeInLine).toBe(3)

      const claimed = await ctx.db.transaction(async (tx) => {
        const next = await lockNextQueuedDownloadJob(tx, { now: new Date() })
        return (
          next &&
          claimQueuedDownloadJob(tx, next.id, new Date(Date.now() + 60_000))
        )
      })
      expect(claimed?.id).toBe(ahead.id)
      const started = Date.now()
      for (;;) {
        const [title] = (await stream.next()).value!.titles
        if (title?.placeInLine === 2) {
          break
        }
      }
      expect(Date.now() - started).toBeLessThan(5_500)
    } finally {
      close()
    }
  }, 15_000)

  it('refuses more than 1000 titles, as GetRequestStatuses does', async () => {
    const targets = Array.from({ length: 1001 }, (_, i) => ({
      target: { case: 'tmdbMovieId' as const, value: i + 1 },
    }))
    const stream = sourcesClient(alice.headers)
      .watchRequestStats({ targets })
      [Symbol.asyncIterator]()
    expect(await codeOf(stream.next())).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        sourcesClient(alice.headers).getRequestStatuses({ targets }),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        sourcesClient(alice.headers).getRequestStatuses({
          targets: targets.slice(0, 1000),
        }),
      ),
    ).toBe('ok')
  })

  it('refuses a caller without Cinema access', async () => {
    const stream = sourcesClient(outsider.headers)
      .watchRequestStats({ targets: [movieStatsTarget] })
      [Symbol.asyncIterator]()
    expect(await codeOf(stream.next())).toBe(Code.FailedPrecondition)
  })
})

function myRequests(account: TestUser) {
  return sourcesClient(account.headers)
    .listMyRequests({})
    .then((res) => res.requests)
}

function cancel(account: TestUser, requestId: string) {
  return sourcesClient(account.headers).cancelMyRequest({ requestId })
}

async function cancelledEvents() {
  return ctx.db
    .select()
    .from(cinemaDownloadJobEvents)
    .where(eq(cinemaDownloadJobEvents.kind, 'cancelled'))
}

// Holds a lock on the job until release is called, standing in for a transaction in flight.
async function holdJobLock(
  lock: (tx: DbOrTx) => Promise<unknown>,
  then: (tx: DbOrTx) => Promise<unknown> = async () => {},
) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let locked!: () => void
  const holding = new Promise<void>((resolve) => (locked = resolve))
  const done = ctx.db.transaction(async (tx) => {
    await lock(tx)
    locked()
    await gate
    await then(tx)
  })
  await holding
  return {
    release: async () => {
      release()
      await done
    },
  }
}

function pause(ms = 150) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('ListMyRequests', () => {
  it("lists the caller's own requests newest first, without others' ones", async () => {
    await request(alice, movieTarget)
    // The next episode has not aired, so nothing else is queued.
    await request(alice, episodeTarget(2, 2))
    await request(bob, episodeTarget(1, 1))

    const mine = await myRequests(alice)
    expect(mine.map((r) => r.displayTitle)).toEqual([
      'Breaking Bad S02E02',
      'The Matrix',
    ])
    expect(mine[0]).toMatchObject({
      seriesTitle: 'Breaking Bad',
      episodeTitle: 'Episode 2',
      mode: RequestMode.WHEN_READY,
      step: ViewerStep.FINDING_A_COPY,
    })
    expect(mine[0]!.target?.target.value).toMatchObject({
      tmdbSeriesId: SERIES_TMDB_ID,
      seasonNumber: 2,
      episodeNumber: 2,
    })
    expect(mine[0]!.requestedAt).toBeDefined()
    expect(mine[0]!.posterUrl).toContain('/poster/bb-poster.jpg?sig=')
    expect(mine[0]!.stillUrl).toContain('/still/s2e2.jpg?sig=')
    expect(mine[1]!.seriesTitle).toBe('')
    expect(mine[1]!.episodeTitle).toBe('')
    expect(mine[1]!.posterUrl).toContain('/poster/matrix-poster.jpg?sig=')
    expect(mine[1]!.stillUrl).toBe('')
    expect((await myRequests(bob)).map((r) => r.displayTitle).sort()).toEqual([
      'Breaking Bad S01E01',
      'Breaking Bad S01E02',
    ])
  })

  it('lists a next episode queued for the caller', async () => {
    await request(alice, episodeTarget(1, 2))
    const mine = await myRequests(alice)
    expect(mine.map((r) => r.displayTitle).sort()).toEqual([
      'Breaking Bad S01E02',
      'Breaking Bad S01E03',
    ])
  })

  it('keeps finished requests for 30 days', async () => {
    await request(alice, movieTarget)
    await request(alice, episodeTarget(2, 2))
    const day = 24 * 60 * 60 * 1000
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'ready', updatedAt: new Date(Date.now() - 31 * day) })
      .where(eq(cinemaDownloadJobs.tmdbMovieId, MOVIE_TMDB_ID))
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({
        status: 'unavailable',
        updatedAt: new Date(Date.now() - 29 * day),
      })
      .where(eq(cinemaDownloadJobs.episodeNumber, 2))
    const mine = await myRequests(alice)
    expect(mine.map((r) => [r.displayTitle, r.step])).toEqual([
      ['Breaking Bad S02E02', ViewerStep.UNAVAILABLE],
    ])
  })

  it('gives the library movie or series ID once the title has one', async () => {
    await request(alice, movieTarget)
    await request(alice, episodeTarget(2, 2))
    expect((await myRequests(alice)).map((r) => r.libraryId)).toEqual(['', ''])

    await addMovieToLibrary()
    await addEpisodeToLibrary(2, 2)
    const [movie] = await ctx.db.select().from(cinemaMovies)
    const [series] = await ctx.db.select().from(cinemaSeries)
    expect((await myRequests(alice)).map((r) => r.libraryId)).toEqual([
      series!.id,
      movie!.id,
    ])
  })

  it('never names sources, candidates, or downloader steps', async () => {
    await requestNow(alice, movieTarget)
    await waitForCandidates()
    await ctx.db.update(cinemaDownloadJobs).set({
      status: 'downloading',
      downloaderStep: 'preparing_playback',
    })
    const res = await sourcesClient(alice.headers).listMyRequests({})
    expect(res.requests[0]).toMatchObject({
      mode: RequestMode.ASAP,
      step: ViewerStep.GETTING_READY_TO_PLAY,
    })
    const json = toJsonString(ListMyRequestsResponseSchema, res).toLowerCase()
    for (const word of ['test source', 'play-now', 'torrent', 'preparing']) {
      expect(json).not.toContain(word)
    }
  })

  it('shows low storage while the finished file waits for space', async () => {
    await requestNow(alice, movieTarget)
    await waitForCandidates()
    await ctx.db.update(cinemaDownloadJobs).set({
      status: 'downloading',
      downloaderStep: 'saving',
      waitReason: 'low_storage',
      waitingSince: new Date(),
      notBefore: new Date(Date.now() + 60_000),
    })
    const res = await sourcesClient(alice.headers).listMyRequests({})
    expect(res.requests[0]).toMatchObject({
      mode: RequestMode.ASAP,
      step: ViewerStep.LOW_STORAGE,
    })
  })

  it('refuses callers without Cinema access', async () => {
    expect(await codeOf(myRequests(outsider))).toBe(Code.FailedPrecondition)
  })
})

describe('CancelMyRequest', () => {
  it('keeps a shared job until the last viewer withdraws', async () => {
    await request(alice, movieTarget)
    await request(bob, movieTarget)

    const [alices] = await myRequests(alice)
    await cancel(alice, alices!.id)
    expect(await myRequests(alice)).toEqual([])
    expect((await movieJob()).status).toBe('queued')
    expect(await cancelledEvents()).toEqual([])

    const [bobs] = await myRequests(bob)
    await cancel(bob, bobs!.id)
    expect((await movieJob()).status).toBe('cancelled')
    const events = await cancelledEvents()
    expect(events.map((e) => [e.userId, e.details])).toEqual([[bob.id, {}]])

    // Removing it again succeeds.
    expect(await codeOf(cancel(bob, bobs!.id))).toBe('ok')
  })

  it("leaves other viewers' requests alone", async () => {
    await request(bob, movieTarget)
    await request(alice, episodeTarget(1, 1))
    const [bobs] = await myRequests(bob)

    expect(await codeOf(cancel(alice, bobs!.id))).toBe('ok')
    expect(await codeOf(cancel(alice, randomUUID()))).toBe('ok')
    expect(await requesters()).toEqual({
      movie: 'bob',
      S1E1: 'alice',
      S1E2: 'alice',
    })
    expect(await codeOf(cancel(alice, 'nope'))).toBe(Code.InvalidArgument)
    expect(await codeOf(cancel(outsider, bobs!.id))).toBe(
      Code.FailedPrecondition,
    )
  })

  // Active episode jobs as "S<season>E<episode>" mapped to their status.
  async function episodeJobStatuses(): Promise<Record<string, string>> {
    const rows = await ctx.db.select().from(cinemaDownloadJobs)
    return Object.fromEntries(
      rows.map((r) => [`S${r.seasonNumber}E${r.episodeNumber}`, r.status]),
    )
  }

  function requestFor(
    items: { id: string; displayTitle: string }[],
    suffix: string,
  ) {
    return items.find((r) => r.displayTitle.endsWith(suffix))!.id
  }

  it('leaves the next episode queued when the episode before it is cancelled', async () => {
    await request(alice, episodeTarget(1, 2))
    await cancel(alice, requestFor(await myRequests(alice), 'S01E02'))
    expect(await requesters()).toEqual({ S1E3: 'alice' })
    expect(await episodeJobStatuses()).toEqual({
      S1E2: 'cancelled',
      S1E3: 'queued',
    })
  })

  it('lets a viewer cancel a next episode queued for them', async () => {
    await request(alice, episodeTarget(1, 2))
    await cancel(alice, requestFor(await myRequests(alice), 'S01E03'))
    expect(await requesters()).toEqual({ S1E2: 'alice' })
    expect(await episodeJobStatuses()).toEqual({
      S1E2: 'queued',
      S1E3: 'cancelled',
    })
    expect(await statusesOf(alice, [1, 3])).toEqual([
      RequestStatus.NOT_REQUESTED,
    ])
  })

  it('keeps a job another viewer has queued', async () => {
    await request(bob, episodeTarget(1, 1))
    await request(alice, episodeTarget(1, 2))
    await cancel(alice, requestFor(await myRequests(alice), 'S01E02'))
    expect(await requesters()).toEqual({
      S1E1: 'bob',
      S1E2: 'bob',
      S1E3: 'alice',
    })
    expect(await episodeJobStatuses()).toEqual({
      S1E1: 'queued',
      S1E2: 'queued',
      S1E3: 'queued',
    })
  })

  it("lowers a queued job's priority to the requests left on it", async () => {
    await request(alice, seasonTarget(1))
    await request(bob, episodeTarget(1, 3))
    expect((await episodeJobPriorities()).S1E3).toBe('high')
    const bobs = await myRequests(bob)
    await cancel(bob, bobs.find((r) => r.displayTitle.endsWith('S01E03'))!.id)
    expect((await episodeJobPriorities()).S1E3).toBe('low')
  })

  it('turns a queued Play now job back into Download and clears its candidates', async () => {
    await requestNow(alice, movieTarget)
    await waitForCandidates()
    await request(bob, movieTarget)
    const [alices] = await myRequests(alice)
    await cancel(alice, alices!.id)
    const job = await movieJob()
    expect(job).toMatchObject({
      status: 'queued',
      mode: 'when_ready',
      candidates: null,
      attempts: 0,
    })
  })

  it('cancels a downloading job when the last viewer withdraws', async () => {
    await request(alice, movieTarget)
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'downloading', leaseToken: randomUUID() })
    const [alices] = await myRequests(alice)
    await cancel(alice, alices!.id)
    expect((await movieJob()).status).toBe('cancelled')
  })

  it('keeps a job the relay is serving', async () => {
    await requestNow(alice, movieTarget)
    await waitForCandidates()
    await ctx.db.update(cinemaDownloadJobs).set({
      status: 'downloading',
      leaseToken: randomUUID(),
      servingStartedAt: new Date(),
    })
    const [alices] = await myRequests(alice)
    await cancel(alice, alices!.id)
    expect(await myRequests(alice)).toEqual([])
    expect((await movieJob()).status).toBe('downloading')
    expect(await cancelledEvents()).toEqual([])
  })

  it('dismisses a finished request without touching its job', async () => {
    await request(alice, movieTarget)
    await ctx.db.update(cinemaDownloadJobs).set({ status: 'ready' })
    const [alices] = await myRequests(alice)
    await cancel(alice, alices!.id)
    expect(await myRequests(alice)).toEqual([])
    expect((await movieJob()).status).toBe('ready')
    expect(await cancelledEvents()).toEqual([])
  })

  it('records a skip for a queued or downloading episode only', async () => {
    const skips = async () =>
      (await ctx.db.select().from(cinemaSkippedEpisodes)).map((r) => [
        r.userId,
        `S${r.seasonNumber}E${r.episodeNumber}`,
      ])
    await request(alice, movieTarget)
    await request(alice, seasonTarget(1))
    await request(bob, episodeTarget(1, 1))
    const setStatus = (
      episodeNumber: number,
      status: 'downloading' | 'unavailable' | 'ready',
    ) =>
      ctx.db
        .update(cinemaDownloadJobs)
        .set({ status })
        .where(eq(cinemaDownloadJobs.episodeNumber, episodeNumber))
    const mine = await myRequests(alice)
    await setStatus(2, 'unavailable')
    await setStatus(3, 'ready')
    await cancel(alice, mine.find((r) => r.displayTitle === 'The Matrix')!.id)
    await cancel(alice, requestFor(mine, 'S01E02'))
    await cancel(alice, requestFor(mine, 'S01E03'))
    expect(await skips()).toEqual([])

    // Bob is still on the job, so it keeps going; the skip is hers alone.
    await setStatus(1, 'downloading')
    await cancel(alice, requestFor(mine, 'S01E01'))
    expect(await skips()).toEqual([[alice.id, 'S1E1']])
  })

  it('never leaves a joining viewer on the job a cancel ended', async () => {
    await request(alice, movieTarget)
    const job = await movieJob()
    const [alices] = await myRequests(alice)
    const held = await holdJobLock((tx) =>
      getDownloadJobByIdForUpdate(tx, job.id),
    )
    // The cancel queues for the lock first, then the join.
    const cancelled = cancel(alice, alices!.id)
    await pause()
    const joined = request(bob, movieTarget)
    await pause()
    await held.release()
    await Promise.all([cancelled, joined])

    expect((await getDownloadJobById(ctx.db, job.id))!.status).toBe('cancelled')
    const rows = await ctx.db
      .select({ job: cinemaDownloadJobs, request: cinemaRequests })
      .from(cinemaRequests)
      .innerJoin(
        cinemaDownloadJobs,
        eq(cinemaDownloadJobs.id, cinemaRequests.jobId),
      )
    expect(
      rows.map((r) => [r.request.userId, r.job.status, r.job.id === job.id]),
    ).toEqual([[bob.id, 'queued', false]])
  })

  it('keeps a job that finishes while a cancel waits, and a cancelled job cannot finish', async () => {
    await request(alice, movieTarget)
    const lease = { jobId: (await movieJob()).id, leaseToken: randomUUID() }
    const setDownloading = () =>
      ctx.db
        .update(cinemaDownloadJobs)
        .set({ status: 'downloading', leaseToken: lease.leaseToken })
    await setDownloading()

    const held = await holdJobLock(
      (tx) => getLeasedDownloadJobForUpdate(tx, lease),
      (tx) => updateLeasedDownloadJob(tx, lease, { status: 'ready' }),
    )
    const [alices] = await myRequests(alice)
    const cancelled = cancel(alice, alices!.id)
    await pause()
    await held.release()
    await cancelled
    expect((await movieJob()).status).toBe('ready')
    expect(await myRequests(alice)).toEqual([])
    expect(await cancelledEvents()).toEqual([])

    await ctx.db.delete(cinemaDownloadJobs)
    await request(alice, movieTarget)
    lease.jobId = (await movieJob()).id
    await setDownloading()
    const [again] = await myRequests(alice)
    await cancel(alice, again!.id)
    expect(
      await updateLeasedDownloadJob(ctx.db, lease, { status: 'ready' }),
    ).toBeNull()
    expect((await movieJob()).status).toBe('cancelled')
  })
})

describe('ListCatalogSeasons', () => {
  it('lists seasons in order with their episodes', async () => {
    const res = await sourcesClient(alice.headers).listCatalogSeasons({
      tmdbSeriesId: SERIES_TMDB_ID,
    })
    expect(res.seasons.map((s) => s.summary?.seasonNumber)).toEqual([1, 2])
    expect(res.seasons[1]!.episodes.map((e) => e.episodeNumber)).toEqual([
      1, 2, 3, 4,
    ])
    expect(res.seasons[1]!.episodes[2]!.airDate).toBe(UNAIRED)
  })

  it('reports an unknown series as not found', async () => {
    expect(
      await codeOf(
        sourcesClient(alice.headers).listCatalogSeasons({ tmdbSeriesId: 42 }),
      ),
    ).toBe(Code.NotFound)
  })
})
