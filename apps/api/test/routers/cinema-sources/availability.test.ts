import { randomUUID } from 'node:crypto'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CandidateDropReason,
  CandidateOutcome,
  CinemaSourcesService,
  DownloadJobKind,
  RequestMode,
  SourceTransport,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { HOUSEHOLD_OWNER_ROLE, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import type { NewDownloadJob } from '#/data/cinema/download-job/types.js'
import type { QualityPresetValue } from '#/data/cinema/media-file/types.js'
import { updateQualitySettings } from '#/data/cinema/quality-settings/update-quality-settings.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { listSources } from '#/data/cinema/source/get-source.js'
import { setSourceEnabled } from '#/data/cinema/source/update-source.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaMediaFiles, cinemaMovies } from '#/db/schemas/cinema.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { createAddonClient } from '#/lib/addons/index.js'
import {
  createTmdbClient,
  type TmdbMovieDetails,
  type TmdbSeasonDetails,
  type TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import {
  createTestContext,
  signUp,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// TMDB IDs the fake TMDB client knows. Anything else has no IMDb ID.
const MOVIE_TMDB_ID = 603
const MOVIE_IMDB_ID = 'tt0133093'
const SERIES_TMDB_ID = 1396
const SERIES_IMDB_ID = 'tt0903747'

const STREAM_LINK = 'https://cdn.example/matrix.mp4'
const GOOD_STREAMS = {
  streams: [
    {
      name: 'Good Direct',
      title: 'The Matrix 1080p WEB',
      url: STREAM_LINK,
      behaviorHints: { videoSize: 2_000_000_000 },
    },
  ],
}

const GIB = 1024 ** 3
const HOUR_MS = 60 * 60 * 1000

function directStream(title: string, sizeBytes: number) {
  return {
    name: 'Direct',
    title,
    url: `https://cdn.example/${encodeURIComponent(title)}.mp4`,
    behaviorHints: { videoSize: sizeBytes },
  }
}

// One offer in each quality tier, sized to sit inside its tier for a two hour film.
const TIER_STREAMS = {
  streams: [
    directStream('The Matrix 2160p WEB', 20 * GIB),
    directStream('The Matrix 1080p WEB', 6 * GIB),
    directStream('The Matrix 720p WEB', 2 * GIB),
  ],
}

// A full-size 4K offer, a 4K one at 5 GiB per hour of a two hour film, and a 1080p one.
const SMALL_STREAMS = {
  streams: [
    directStream('The Matrix 2160p WEB small', 10 * GIB),
    directStream('The Matrix 2160p WEB', 20 * GIB),
    directStream('The Matrix 1080p WEB', 6 * GIB),
  ],
}

const LANGUAGE_STREAMS = {
  streams: [
    directStream('The Matrix 1080p WEB Hindi', 6 * GIB),
    directStream('The Matrix 1080p WEB English', 6 * GIB),
  ],
}

let addonServer: Server
let addonOrigin: string
// Paths the fake add-ons were asked for, in order.
let requested: string[]
// Episodes the fake Cinemeta lists for the series. Empty means it does not know it.
let cinemetaVideos: unknown[]

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let superAdmin: TestUser
let viewer: TestUser
let outsider: TestUser

function movieDetails(title: string): TmdbMovieDetails {
  return {
    tmdbId: MOVIE_TMDB_ID,
    title,
    overview: '',
    releaseYear: 1999,
    releaseDate: '1999-03-31',
    runtimeMinutes: 136,
    posterPath: null,
    backdropPath: null,
    originalLanguage: null,
  }
}

function seriesDetails(title: string): TmdbSeriesDetails {
  return {
    tmdbId: SERIES_TMDB_ID,
    title,
    overview: '',
    firstAirYear: 2008,
    status: null,
    nextEpisodeToAir: null,
    posterPath: null,
    backdropPath: null,
    originalLanguage: null,
    seasons: [],
  }
}

// TMDB lists the series as one long season of five weekly episodes.
function longSeason(): TmdbSeasonDetails {
  return {
    tmdbSeriesId: SERIES_TMDB_ID,
    seasonNumber: 1,
    episodes: [1, 2, 3, 4, 5].map((n) => ({
      tmdbId: 1000 + n,
      episodeNumber: n,
      title: `Episode ${n}`,
      overview: '',
      airDate: `2023-07-0${n}`,
      runtimeMinutes: 24,
      stillPath: null,
    })),
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

// /good answers with one stream, /tiers with one per quality tier, /small with a 4K offer too
// small for its tier, /langs with one per language, /empty with none, /slow never answers,
// /broken fails.
function serveAddons(path: string, res: ServerResponse): void {
  if (path === `/cinemeta/meta/series/${SERIES_IMDB_ID}.json`) {
    sendJson(res, 200, { meta: { videos: cinemetaVideos } })
    return
  }
  requested.push(path)
  if (path.startsWith('/good/')) {
    sendJson(res, 200, GOOD_STREAMS)
  } else if (path.startsWith('/tiers/')) {
    sendJson(res, 200, TIER_STREAMS)
  } else if (path.startsWith('/small/')) {
    sendJson(res, 200, SMALL_STREAMS)
  } else if (path.startsWith('/langs/')) {
    sendJson(res, 200, LANGUAGE_STREAMS)
  } else if (path.startsWith('/empty/')) {
    sendJson(res, 200, { streams: [] })
  } else if (path.startsWith('/broken/')) {
    sendJson(res, 500, {})
  }
}

function addSource(name: string) {
  return createSource(ctx.db, {
    manifestUrl: `${addonOrigin}/${name}/manifest.json`,
    name: `${name} add-on`,
  })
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

const MOVIE_TARGET = { kind: 'movie', tmdbMovieId: MOVIE_TMDB_ID } as const

// Queues a job for the movie, a Download request unless overridden. A title has one active job.
async function addJob(overrides: Partial<NewDownloadJob> = {}) {
  const job = await createDownloadJobIfNoneActive(ctx.db, {
    target: MOVIE_TARGET,
    displayTitle: 'The Matrix',
    priority: 'medium',
    mode: 'when_ready',
    ...overrides,
  })
  return job!
}

// Stores a probed copy of the movie at a preset.
async function storeCopy(preset: QualityPresetValue, durationMs: number) {
  const [movie] = await ctx.db
    .insert(cinemaMovies)
    .values({ tmdbId: MOVIE_TMDB_ID, title: 'The Matrix' })
    .returning()
  const objectId = `obj-${randomUUID()}`
  await ctx.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes: 1000n })
  await ctx.db.insert(cinemaMediaFiles).values({
    objectId,
    filename: 'video.mp4',
    container: 'mp4',
    movieId: movie!.id,
    height: 720,
    videoCodec: 'h264',
    durationMs: BigInt(durationMs),
    matchedPreset: preset,
  })
}

// The offers' heights in the order the reply lists them: ranked first, by rank.
async function rankedHeights(
  request: Parameters<Client<typeof CinemaSourcesService>['listCandidates']>[0],
) {
  const { candidates } = await sourcesClient(superAdmin.headers).listCandidates(
    request,
  )
  return candidates.map((c) => c.candidate?.resolutionHeight)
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

beforeAll(async () => {
  addonServer = createServer((req, res) => serveAddons(req.url ?? '/', res))
  await new Promise<void>((resolve) =>
    addonServer.listen(0, '127.0.0.1', resolve),
  )
  addonOrigin = `http://127.0.0.1:${(addonServer.address() as AddressInfo).port}`

  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getMovieImdbId(id: number) {
      return id === MOVIE_TMDB_ID ? MOVIE_IMDB_ID : null
    },
    async getSeriesImdbId(id: number) {
      return id === SERIES_TMDB_ID ? SERIES_IMDB_ID : null
    },
    async getMovie(id: number) {
      return id === MOVIE_TMDB_ID ? movieDetails('The Matrix') : null
    },
    async getMovieOriginalLanguage() {
      return null
    },
    async getSeries(id: number) {
      return id === SERIES_TMDB_ID ? seriesDetails('Breaking Bad') : null
    },
    async getSeason(id: number, seasonNumber: number) {
      return id === SERIES_TMDB_ID && seasonNumber === 1 ? longSeason() : null
    },
  }

  database = await createTestDatabase()
  ctx = createTestContext(database, {
    tmdb,
    addons: createAddonClient({
      allowList: ['127.0.0.1'],
      cinemetaUrl: `${addonOrigin}/cinemeta`,
      maxRetries: 0,
      timeoutMs: 200,
    }),
  })
  app = createApp(ctx, await loadModules())

  superAdmin = await signUp(ctx, 'super@example.com')
  await database.db
    .update(user)
    .set({ role: SUPER_ADMIN_ROLE })
    .where(eq(user.id, superAdmin.id))
  viewer = await makeCinemaViewer('viewer@example.com')
  outsider = await signUp(ctx, 'outsider@example.com')
})

afterAll(async () => {
  await database?.drop()
  addonServer?.closeAllConnections()
  await new Promise((resolve) => addonServer?.close(resolve))
})

beforeEach(async () => {
  requested = []
  cinemetaVideos = []
  await database.db.delete(cinemaSources)
  await database.db.delete(cinemaDownloadJobs)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(cinemaMovies)
  await updateQualitySettings(database.db, {
    whenReadyPreset: '1080p',
    upgradePreset: '4k',
  })
})

describe('CheckRequestable', () => {
  it('says yes from one source when another times out, and records both', async () => {
    const slow = await addSource('slow')
    const good = await addSource('good')

    const res = await sourcesClient(viewer.headers).checkRequestable({
      target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
    })
    expect(res.requestable).toBe(true)

    const rows = new Map((await listSources(ctx.db)).map((s) => [s.id, s]))
    expect(rows.get(good.id)?.lastCheckedAt).toBeInstanceOf(Date)
    expect(rows.get(good.id)?.lastError).toBeNull()
    expect(rows.get(slow.id)?.lastCheckedAt).toBeInstanceOf(Date)
    expect(rows.get(slow.id)?.lastError).toBeTruthy()
  })

  it('says no when every source is empty or broken', async () => {
    await addSource('empty')
    await addSource('broken')
    const res = await sourcesClient(viewer.headers).checkRequestable({
      target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
    })
    expect(res.requestable).toBe(false)
  })

  it('replies with only yes or no, never source names or links', async () => {
    await addSource('good')
    const res = await app.request(
      `${RPC_PREFIX}/lumavault.cinema.v1.CinemaSourcesService/CheckRequestable`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: viewer.headers.get('authorization')!,
        },
        body: JSON.stringify({ target: { tmdbMovieId: MOVIE_TMDB_ID } }),
      },
    )
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(JSON.parse(body)).toEqual({ requestable: true })
    expect(body).not.toContain('add-on')
    expect(body).not.toContain('cdn.example')
    expect(body).not.toContain('127.0.0.1')
  })

  it('asks sources for an episode by IMDb ID, season, and episode', async () => {
    await addSource('good')
    const res = await sourcesClient(viewer.headers).checkRequestable({
      target: {
        target: {
          case: 'episode',
          value: {
            tmdbSeriesId: SERIES_TMDB_ID,
            seasonNumber: 2,
            episodeNumber: 5,
          },
        },
      },
    })
    expect(res.requestable).toBe(true)
    expect(requested).toEqual([
      `/good/stream/series/${SERIES_IMDB_ID}:2:5.json`,
    ])
  })

  it('asks sources by Cinemeta numbering when TMDB lists one long season', async () => {
    await addSource('good')
    // Cinemeta splits it in two and dates each episode a day earlier, in UTC.
    cinemetaVideos = [
      { season: 1, episode: 1, released: '2023-06-30T15:00:00.000Z' },
      { season: 1, episode: 2, released: '2023-07-01T15:00:00.000Z' },
      { season: 1, episode: 3, released: '2023-07-02T15:00:00.000Z' },
      { season: 2, episode: 1, released: '2023-07-03T15:00:00.000Z' },
      { season: 2, episode: 2, released: '2023-07-04T15:00:00.000Z' },
    ]
    const res = await sourcesClient(viewer.headers).checkRequestable({
      target: {
        target: {
          case: 'episode',
          value: {
            tmdbSeriesId: SERIES_TMDB_ID,
            seasonNumber: 1,
            episodeNumber: 5,
          },
        },
      },
    })
    expect(res.requestable).toBe(true)
    expect(requested).toEqual([
      `/good/stream/series/${SERIES_IMDB_ID}:2:2.json`,
    ])
  })

  it('says no without asking any source when the title has no IMDb ID', async () => {
    await addSource('good')
    const res = await sourcesClient(viewer.headers).checkRequestable({
      target: { target: { case: 'tmdbMovieId', value: 999 } },
    })
    expect(res.requestable).toBe(false)
    expect(requested).toEqual([])
  })

  it('skips disabled sources', async () => {
    const good = await addSource('good')
    await setSourceEnabled(ctx.db, good.id, false)
    const res = await sourcesClient(viewer.headers).checkRequestable({
      target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
    })
    expect(res.requestable).toBe(false)
    expect(requested).toEqual([])
  })

  it('rejects a missing target and a user without Cinema access', async () => {
    expect(
      await codeOf(sourcesClient(viewer.headers).checkRequestable({})),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        sourcesClient(outsider.headers).checkRequestable({
          target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
        }),
      ),
    ).toBe(Code.FailedPrecondition)
  })
})

describe('ListCandidates', () => {
  it('lists every enabled source offer for the job title with its source name', async () => {
    const good = await addSource('good')
    await addSource('slow')
    const job = await addJob()

    const { candidates } = await sourcesClient(
      superAdmin.headers,
    ).listCandidates({ jobId: job.id })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.candidate).toMatchObject({
      sourceId: good.id,
      sourceName: 'good add-on',
      streamTitle: 'Good Direct\nThe Matrix 1080p WEB',
      transport: SourceTransport.HTTPS,
      resolutionHeight: 1080,
      sizeBytes: 2_000_000_000n,
    })
    expect(candidates[0]?.candidate?.seeders).toBeUndefined()
    expect(candidates[0]?.verdict).toMatchObject({
      outcome: CandidateOutcome.KEPT,
      rank: 0,
    })
  })

  it('judges by the mode asked for, and by the job mode when none is', async () => {
    await addSource('good')
    const client = sourcesClient(superAdmin.headers)
    const verdicts = async (
      request: Parameters<typeof client.listCandidates>[0],
    ) => (await client.listCandidates(request)).candidates.map((c) => c.verdict)
    // Play now streams torrents only, so the one direct link is kept by the fallback.
    const byFallback = [{ outcome: CandidateOutcome.KEPT_BY_FALLBACK, rank: 0 }]
    const kept = [{ outcome: CandidateOutcome.KEPT, rank: 0 }]

    const download = await addJob()
    expect(await verdicts({ jobId: download.id })).toMatchObject(kept)
    expect(
      await verdicts({ jobId: download.id, mode: RequestMode.ASAP }),
    ).toMatchObject(byFallback)

    await database.db.delete(cinemaDownloadJobs)
    const playNow = await addJob({ mode: 'asap' })
    expect(await verdicts({ jobId: playNow.id })).toMatchObject(byFallback)
    expect(
      await verdicts({ jobId: playNow.id, mode: RequestMode.WHEN_READY }),
    ).toMatchObject(kept)
  })

  it('ranks by the upgrade preset under upgrade rules', async () => {
    await addSource('tiers')
    const request = await addJob()
    // A request ranks by the Download preset, 1080p here. An offer above it comes last.
    expect(await rankedHeights({ jobId: request.id })).toEqual([
      1080, 720, 2160,
    ])
    expect(
      await rankedHeights({ jobId: request.id, kind: DownloadJobKind.UPGRADE }),
    ).toEqual([2160, 1080, 720])

    await database.db.delete(cinemaDownloadJobs)
    const upgrade = await addJob({ kind: 'upgrade' })
    expect(await rankedHeights({ jobId: upgrade.id })).toEqual([
      2160, 1080, 720,
    ])
    // The mode is not read for an upgrade.
    expect(
      await rankedHeights({ jobId: upgrade.id, mode: RequestMode.ASAP }),
    ).toEqual([2160, 1080, 720])
    expect(
      await rankedHeights({ jobId: upgrade.id, kind: DownloadJobKind.REQUEST }),
    ).toEqual([1080, 720, 2160])
  })

  it('ranks by the stored copy preset under re-download rules', async () => {
    await addSource('tiers')
    const job = await addJob({ kind: 'redownload' })
    // Nothing is stored yet, so it aims at the upgrade preset.
    expect(await rankedHeights({ jobId: job.id })).toEqual([2160, 1080, 720])

    await storeCopy('720p', 2 * HOUR_MS)
    expect(await rankedHeights({ jobId: job.id })).toEqual([720, 1080, 2160])
  })

  it('judges sizes by the stored copy runtime under re-download rules', async () => {
    await addSource('tiers')
    // Against a 20 minute copy every offer is too big for its tier, so none ranks as 4K. With
    // sizes unchecked the 4K offer would come first, as it does when nothing is stored.
    await storeCopy('4k', HOUR_MS / 3)
    const job = await addJob({ kind: 'redownload' })
    expect(await rankedHeights({ jobId: job.id })).toEqual([1080, 720, 2160])
  })

  it('marks an offer too small for its tier once the runtime is known', async () => {
    await addSource('small')
    const job = await addJob({ kind: 'upgrade' })
    const client = sourcesClient(superAdmin.headers)
    const marked = async () =>
      (await client.listCandidates({ jobId: job.id })).candidates.map((c) => [
        c.candidate?.sizeBytes,
        c.verdict?.belowSizeFloor,
      ])
    const [small, full, hd] = [10, 20, 6].map((gib) => BigInt(gib * GIB))
    // Nothing is stored, so no runtime judges the sizes and the first offer stays first.
    expect(await marked()).toEqual([
      [small, false],
      [full, false],
      [hd, false],
    ])

    await storeCopy('1080p', 2 * HOUR_MS)
    expect(await marked()).toEqual([
      [full, false],
      [hd, false],
      [small, true],
    ])
  })

  it('judges with the audio choice of the job', async () => {
    await addSource('langs')
    const client = sourcesClient(superAdmin.headers)
    const verdictOf = async (jobId: string, language: string) => {
      const { candidates } = await client.listCandidates({ jobId })
      return candidates.find((c) => c.candidate?.streamTitle.endsWith(language))
        ?.verdict
    }
    const dropped = {
      outcome: CandidateOutcome.DROPPED,
      dropReason: CandidateDropReason.LANGUAGE,
    }

    const plain = await addJob()
    expect(await verdictOf(plain.id, 'English')).toMatchObject({ rank: 0 })
    expect(await verdictOf(plain.id, 'Hindi')).toMatchObject(dropped)

    await database.db.delete(cinemaDownloadJobs)
    const hindi = await addJob({
      audioLanguage: 'hi',
      whenAudioMissing: 'stop',
    })
    expect(await verdictOf(hindi.id, 'Hindi')).toMatchObject({ rank: 0 })
    expect(await verdictOf(hindi.id, 'English')).toMatchObject(dropped)
  })

  it('rejects a missing or unknown job', async () => {
    await addSource('good')
    const client = sourcesClient(superAdmin.headers)
    expect(await codeOf(client.listCandidates({}))).toBe(Code.InvalidArgument)
    expect(await codeOf(client.listCandidates({ jobId: randomUUID() }))).toBe(
      Code.NotFound,
    )
    expect(requested).toEqual([])
  })

  it('is refused for a viewer', async () => {
    await addSource('good')
    const job = await addJob()
    expect(
      await codeOf(
        sourcesClient(viewer.headers).listCandidates({ jobId: job.id }),
      ),
    ).toBe(Code.PermissionDenied)
    expect(requested).toEqual([])
  })
})
