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
  CandidateOutcome,
  CinemaSourcesService,
  RequestMode,
  SourceTransport,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { HOUSEHOLD_OWNER_ROLE, SUPER_ADMIN_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { listSources } from '#/data/cinema/source/get-source.js'
import { setSourceEnabled } from '#/data/cinema/source/update-source.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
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
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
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

// /good answers with one stream, /empty with none, /slow never answers, /broken fails.
function serveAddons(path: string, res: ServerResponse): void {
  if (path === `/cinemeta/meta/series/${SERIES_IMDB_ID}.json`) {
    sendJson(res, 200, { meta: { videos: cinemetaVideos } })
    return
  }
  requested.push(path)
  if (path.startsWith('/good/')) {
    sendJson(res, 200, GOOD_STREAMS)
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
  await pushAllSchemas(database)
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
  it('lists every enabled source offer with its source name', async () => {
    const good = await addSource('good')
    await addSource('slow')

    const { candidates } = await sourcesClient(
      superAdmin.headers,
    ).listCandidates({
      target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
    })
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

  it('judges the offers by the rules of the mode asked for', async () => {
    await addSource('good')
    // Play now streams torrents only, so the one direct link is kept by the fallback.
    const { candidates } = await sourcesClient(
      superAdmin.headers,
    ).listCandidates({
      target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
      mode: RequestMode.ASAP,
    })
    expect(candidates.map((c) => c.verdict)).toMatchObject([
      { outcome: CandidateOutcome.KEPT_BY_FALLBACK, rank: 0 },
    ])
  })

  it('is refused for a viewer', async () => {
    await addSource('good')
    expect(
      await codeOf(
        sourcesClient(viewer.headers).listCandidates({
          target: { target: { case: 'tmdbMovieId', value: MOVIE_TMDB_ID } },
        }),
      ),
    ).toBe(Code.PermissionDenied)
    expect(requested).toEqual([])
  })
})
