import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CinemaService,
  TitleState,
  type GetTitleSeasonResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  TmdbError,
  type TmdbEpisodeDetails,
  type TmdbSeasonDetails,
} from '#/lib/tmdb/index.js'
import { CINEMA_CATALOG_IMAGE_PATH, RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext, type TestUser } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { fakeTmdbClient } from '#test/support/tmdb.js'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser

const { makeUserInHousehold, insertSeries, insertEpisode, attachFile } =
  cinemaSeed(() => ctx)

function cinemaClient(headers: Headers): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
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

async function codeOf(call: Promise<unknown>): Promise<Code | undefined> {
  try {
    await call
    return undefined
  } catch (err) {
    return ConnectError.from(err).code
  }
}

// What the fake TMDB knows, keyed by series TMDB ID and season number, and whether it is down.
let tmdbSeasons: Map<string, TmdbSeasonDetails>
let tmdbDown: boolean

function tmdbEpisode(
  tmdbId: number,
  episodeNumber: number,
  overrides: Partial<TmdbEpisodeDetails> = {},
): TmdbEpisodeDetails {
  return {
    tmdbId,
    episodeNumber,
    title: `Episode ${episodeNumber}`,
    overview: '',
    airDate: null,
    runtimeMinutes: null,
    stillPath: null,
    ...overrides,
  }
}

function setSeason(
  tmdbSeriesId: number,
  seasonNumber: number,
  episodes: TmdbEpisodeDetails[],
): void {
  tmdbSeasons.set(`${tmdbSeriesId}:${seasonNumber}`, {
    tmdbSeriesId,
    seasonNumber,
    episodes,
  })
}

// A queued download job for an episode with one request on it from the given viewer.
async function requestEpisode(
  user: TestUser,
  tmdbSeriesId: number,
  seasonNumber: number,
  episodeNumber: number,
): Promise<void> {
  const [job] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbSeriesId,
      seasonNumber,
      episodeNumber,
      displayTitle: 'Title',
      priority: 'medium',
      status: 'queued',
    })
    .returning()
  await ctx.db
    .insert(cinemaRequests)
    .values({ userId: user.id, jobId: job!.id, priority: 'medium' })
}

// Each episode as [episode number, id, tmdb id, state], for compact comparisons.
function summary(res: GetTitleSeasonResponse) {
  return res.episodes.map((ep) => [
    ep.episodeNumber,
    ep.id,
    ep.tmdbId,
    ep.state,
  ])
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())
  alice = await makeUserInHousehold('alice@example.com', 'Alice Home', [
    'cinema',
  ])
  bob = await makeUserInHousehold('bob@example.com', 'Bob Home', ['cinema'])
})

beforeEach(async () => {
  tmdbSeasons = new Map()
  tmdbDown = false
  // A fresh client each test also gives a fresh season cache.
  ctx.tmdb = fakeTmdbClient({
    getSeason: async (tmdbSeriesId, seasonNumber) => {
      if (tmdbDown) {
        throw new TmdbError('unavailable', 'TMDB is down')
      }
      return tmdbSeasons.get(`${tmdbSeriesId}:${seasonNumber}`) ?? null
    },
  })
  await ctx.db.delete(cinemaRequests)
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(iamObjectClaims)
})

afterAll(async () => {
  await database.drop()
})

describe('GetTitleSeason', () => {
  it('lists stored and missing episodes once each, with the viewer’s states', async () => {
    const series = await insertSeries({ tmdbId: 1399 })
    const playable = await insertEpisode(series.id, {
      tmdbId: 101,
      seasonNumber: 1,
      episodeNumber: 1,
    })
    await attachFile({ episodeId: playable.id })
    const evicted = await insertEpisode(series.id, {
      tmdbId: 102,
      seasonNumber: 1,
      episodeNumber: 2,
    })
    // An episode of another season stays out of this one.
    await insertEpisode(series.id, {
      tmdbId: 201,
      seasonNumber: 2,
      episodeNumber: 1,
    })
    setSeason(1399, 1, [
      tmdbEpisode(101, 1),
      tmdbEpisode(102, 2),
      tmdbEpisode(103, 3, {
        title: 'The Missing One',
        overview: 'Not stored.',
        airDate: '2011-05-01',
        runtimeMinutes: 55,
        stillPath: '/still.jpg',
      }),
      tmdbEpisode(104, 4),
    ])
    await requestEpisode(alice, 1399, 1, 4)

    const res = await cinemaClient(alice.headers).getTitleSeason({
      tmdbSeriesId: 1399,
      seasonNumber: 1,
    })

    expect(res.seasonNumber).toBe(1)
    expect(res.checked).toBe(true)
    expect(summary(res)).toEqual([
      [1, playable.id, 101, TitleState.PLAYABLE],
      [2, evicted.id, 102, TitleState.EVICTED],
      [3, '', 103, TitleState.NOT_IN_LIBRARY],
      [4, '', 104, TitleState.REQUESTED],
    ])
    const missing = res.episodes[2]!
    expect(missing).toMatchObject({
      seasonNumber: 1,
      title: 'The Missing One',
      overview: 'Not stored.',
      airDate: '2011-05-01',
      runtimeMinutes: 55,
      available: false,
    })
    const still = new URL(missing.stillUrl)
    expect(`${still.origin}${still.pathname}`).toBe(
      `${ctx.config.apiUrl}${CINEMA_CATALOG_IMAGE_PATH}/still/still.jpg`,
    )
    expect(res.episodes[0]!.available).toBe(true)

    // Another viewer's request does not count.
    const forBob = await cinemaClient(bob.headers).getTitleSeason({
      tmdbSeriesId: 1399,
      seasonNumber: 1,
    })
    expect(forBob.episodes[3]!.state).toBe(TitleState.NOT_IN_LIBRARY)
  })

  it('shows a renumbered episode once, at TMDB’s number', async () => {
    const series = await insertSeries({ tmdbId: 1400 })
    // TMDB moved stored episode 205 from 5 to 6 and put a new episode at 5.
    const moved = await insertEpisode(series.id, {
      tmdbId: 205,
      seasonNumber: 1,
      episodeNumber: 5,
    })
    // TMDB gave episode 7 a new ID, so it matches by number.
    const reissued = await insertEpisode(series.id, {
      tmdbId: 300,
      seasonNumber: 1,
      episodeNumber: 7,
    })
    // TMDB no longer lists this one at all; it still shows at its stored number.
    const dropped = await insertEpisode(series.id, {
      tmdbId: 400,
      seasonNumber: 1,
      episodeNumber: 9,
    })
    setSeason(1400, 1, [
      tmdbEpisode(999, 5),
      tmdbEpisode(205, 6),
      tmdbEpisode(301, 7),
    ])
    // A request on the moved episode was filed under its stored number, 5.
    await requestEpisode(alice, 1400, 1, 5)

    const res = await cinemaClient(alice.headers).getTitleSeason({
      tmdbSeriesId: 1400,
      seasonNumber: 1,
    })

    expect(summary(res)).toEqual([
      [5, '', 999, TitleState.NOT_IN_LIBRARY],
      [6, moved.id, 205, TitleState.REQUESTED],
      [7, reissued.id, 300, TitleState.EVICTED],
      [9, dropped.id, 400, TitleState.EVICTED],
    ])
  })

  it('gives a request at a playable episode’s old number to the new episode there', async () => {
    const series = await insertSeries({ tmdbId: 1405 })
    const moved = await insertEpisode(series.id, {
      tmdbId: 205,
      seasonNumber: 1,
      episodeNumber: 5,
    })
    await attachFile({ episodeId: moved.id })
    setSeason(1405, 1, [tmdbEpisode(999, 5), tmdbEpisode(205, 6)])
    await requestEpisode(alice, 1405, 1, 5)

    const res = await cinemaClient(alice.headers).getTitleSeason({
      tmdbSeriesId: 1405,
      seasonNumber: 1,
    })

    expect(summary(res)).toEqual([
      [5, '', 999, TitleState.REQUESTED],
      [6, moved.id, 205, TitleState.PLAYABLE],
    ])
  })

  it('serves season 0 specials, also for a series outside the library', async () => {
    const series = await insertSeries({ tmdbId: 1401 })
    const special = await insertEpisode(series.id, {
      tmdbId: 501,
      seasonNumber: 0,
      episodeNumber: 1,
    })
    setSeason(1401, 0, [tmdbEpisode(501, 1), tmdbEpisode(502, 2)])
    setSeason(1402, 0, [tmdbEpisode(601, 1)])
    const client = cinemaClient(alice.headers)

    const stored = await client.getTitleSeason({
      tmdbSeriesId: 1401,
      seasonNumber: 0,
    })
    expect(stored.seasonNumber).toBe(0)
    expect(summary(stored)).toEqual([
      [1, special.id, 501, TitleState.EVICTED],
      [2, '', 502, TitleState.NOT_IN_LIBRARY],
    ])

    const outside = await client.getTitleSeason({
      tmdbSeriesId: 1402,
      seasonNumber: 0,
    })
    expect(summary(outside)).toEqual([[1, '', 601, TitleState.NOT_IN_LIBRARY]])
  })

  it('still lists stored episodes when TMDB is down, as not checked', async () => {
    const series = await insertSeries({ tmdbId: 1403 })
    const ep = await insertEpisode(series.id, {
      tmdbId: 701,
      seasonNumber: 1,
      episodeNumber: 1,
    })
    await attachFile({ episodeId: ep.id })
    tmdbDown = true
    const client = cinemaClient(alice.headers)

    const res = await client.getTitleSeason({
      tmdbSeriesId: 1403,
      seasonNumber: 1,
    })
    expect(res.checked).toBe(false)
    expect(summary(res)).toEqual([[1, ep.id, 701, TitleState.PLAYABLE]])

    const empty = await client.getTitleSeason({
      tmdbSeriesId: 1403,
      seasonNumber: 2,
    })
    expect(empty.checked).toBe(false)
    expect(empty.episodes).toEqual([])
  })

  it('answers NotFound only when neither the library nor TMDB has the season', async () => {
    const series = await insertSeries({ tmdbId: 1404 })
    const ep = await insertEpisode(series.id, {
      tmdbId: 801,
      seasonNumber: 3,
      episodeNumber: 1,
    })
    const client = cinemaClient(alice.headers)

    const storedOnly = await client.getTitleSeason({
      tmdbSeriesId: 1404,
      seasonNumber: 3,
    })
    expect(storedOnly.checked).toBe(true)
    expect(summary(storedOnly)).toEqual([[1, ep.id, 801, TitleState.EVICTED]])

    expect(
      await codeOf(
        client.getTitleSeason({ tmdbSeriesId: 1404, seasonNumber: 4 }),
      ),
    ).toBe(Code.NotFound)
    expect(
      await codeOf(
        client.getTitleSeason({ tmdbSeriesId: 9999, seasonNumber: 1 }),
      ),
    ).toBe(Code.NotFound)
  })

  it('refuses a missing series ID', async () => {
    expect(
      await codeOf(
        cinemaClient(alice.headers).getTitleSeason({
          tmdbSeriesId: 0,
          seasonNumber: 1,
        }),
      ),
    ).toBe(Code.InvalidArgument)
  })
})
