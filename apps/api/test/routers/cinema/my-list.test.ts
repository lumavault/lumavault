import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CatalogKind,
  CinemaService,
  TmdbTitleRefSchema,
  type ListMyListResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getMyListTitles } from '#/data/cinema/my-list/get-my-list.js'
import { member } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import { iamHouseholds, iamObjectClaims } from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { cinemaSeed, myListTitleOf } from '#test/support/cinema.js'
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

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser
let photosOnlyUser: TestUser
let homelessUser: TestUser

const {
  makeUserInHousehold,
  insertMovie,
  insertSeries,
  insertEpisode,
  attachFile,
} = cinemaSeed(() => ctx)

function cinemaClient(headers?: Headers): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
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

async function codeOf(promise: Promise<unknown>): Promise<Code | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

type TitleKey = MessageInitShape<typeof TmdbTitleRefSchema>

function movieRef(movie: { tmdbId: number }): TitleKey {
  return { kind: CatalogKind.MOVIE, tmdbId: movie.tmdbId }
}

function seriesRef(series: { tmdbId: number }): TitleKey {
  return { kind: CatalogKind.SERIES, tmdbId: series.tmdbId }
}

// Each listed item as kind:id with its available flag, in response order.
function itemsOf(res: ListMyListResponse): [string, boolean][] {
  return res.items.map((entry) => {
    const { item } = entry
    if (item.case === 'movie') {
      return [`movie:${item.value.id}`, item.value.available]
    }
    if (item.case === 'series') {
      return [`series:${item.value.id}`, item.value.available]
    }
    throw new Error('unexpected My List item')
  })
}

async function setCinemaAccess(u: TestUser, apps: IamApp[]): Promise<void> {
  const [row] = await ctx.db
    .select({ householdId: member.organizationId })
    .from(member)
    .where(eq(member.userId, u.id))
  await ctx.db
    .update(iamHouseholds)
    .set({ enabledApps: apps })
    .where(eq(iamHouseholds.householdId, row!.householdId))
}

async function playableMovie(title: string) {
  const movie = await insertMovie({ title })
  await attachFile({ movieId: movie.id })
  return movie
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
  photosOnlyUser = await makeUserInHousehold(
    'photos@example.com',
    'Photos Only',
    ['photos'],
  )
  homelessUser = await signUp(ctx, 'homeless@example.com')
})

beforeEach(async () => {
  await ctx.db.delete(cinemaMyList)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
})

afterAll(async () => {
  await database.drop()
})

describe('My List access', () => {
  const calls: [
    string,
    (c: ReturnType<typeof cinemaClient>) => Promise<unknown>,
  ][] = [
    ['AddToMyList', (c) => c.addToMyList({ title: movieRef({ tmdbId: 1 }) })],
    [
      'RemoveFromMyList',
      (c) => c.removeFromMyList({ title: movieRef({ tmdbId: 1 }) }),
    ],
    ['ListMyList', (c) => c.listMyList({})],
    ['GetMyListIds', (c) => c.getMyListIds({})],
  ]

  it.each(calls)('%s rejects unauthenticated callers', async (_name, call) => {
    expect(await codeOf(call(cinemaClient()))).toBe(Code.Unauthenticated)
  })

  it.each(calls)(
    '%s refuses a household without Cinema enabled',
    async (_name, call) => {
      expect(await codeOf(call(cinemaClient(photosOnlyUser.headers)))).toBe(
        Code.PermissionDenied,
      )
    },
  )

  it.each(calls)(
    '%s refuses a regular user with no household',
    async (_name, call) => {
      expect(await codeOf(call(cinemaClient(homelessUser.headers)))).toBe(
        Code.FailedPrecondition,
      )
    },
  )

  it('keeps a list while access is revoked and returns it when restored', async () => {
    const movie = await playableMovie('Dune')
    const client = cinemaClient(alice.headers)
    await client.addToMyList({ title: movieRef(movie) })

    await setCinemaAccess(alice, ['photos'])
    try {
      expect(await codeOf(client.getMyListIds({}))).toBe(Code.PermissionDenied)
    } finally {
      await setCinemaAccess(alice, ['cinema'])
    }
    expect((await client.getMyListIds({})).movieTmdbIds).toEqual([movie.tmdbId])
  })
})

describe('AddToMyList and RemoveFromMyList', () => {
  it('changes only the caller list', async () => {
    const movie = await playableMovie('Dune')
    const series = await insertSeries({ title: 'Severance' })
    await attachFile({ episodeId: (await insertEpisode(series.id)).id })
    const a = cinemaClient(alice.headers)
    const b = cinemaClient(bob.headers)

    await a.addToMyList({ title: movieRef(movie) })
    await a.addToMyList({ title: seriesRef(series) })
    await b.addToMyList({ title: movieRef(movie) })

    expect(await a.getMyListIds({})).toMatchObject({
      movieTmdbIds: [movie.tmdbId],
      seriesTmdbIds: [series.tmdbId],
    })
    expect(await b.getMyListIds({})).toMatchObject({
      movieTmdbIds: [movie.tmdbId],
      seriesTmdbIds: [],
    })

    await b.removeFromMyList({ title: movieRef(movie) })
    expect((await b.getMyListIds({})).movieTmdbIds).toEqual([])
    expect((await a.getMyListIds({})).movieTmdbIds).toEqual([movie.tmdbId])
    expect(itemsOf(await b.listMyList({}))).toEqual([])
  })

  it('gives one row for parallel adds of one title', async () => {
    const movie = await playableMovie('Dune')
    const client = cinemaClient(alice.headers)
    await Promise.all(
      Array.from({ length: 5 }, () =>
        client.addToMyList({ title: movieRef(movie) }),
      ),
    )
    const rows = await ctx.db
      .select()
      .from(cinemaMyList)
      .where(eq(cinemaMyList.userId, alice.id))
    expect(rows).toHaveLength(1)
  })

  it('succeeds when removing a title that is not on the list', async () => {
    const movie = await playableMovie('Dune')
    const client = cinemaClient(alice.headers)
    await client.removeFromMyList({ title: movieRef(movie) })
    await client.removeFromMyList({ title: seriesRef({ tmdbId: 999_999 }) })
    expect(await client.getMyListIds({})).toMatchObject({
      movieTmdbIds: [],
      seriesTmdbIds: [],
    })
  })

  it('saves a title outside the library, kept in the IDs and skipped by the list', async () => {
    const client = cinemaClient(alice.headers)
    await client.addToMyList({ title: movieRef({ tmdbId: 900_001 }) })
    await client.addToMyList({ title: seriesRef({ tmdbId: 900_002 }) })
    expect(await client.getMyListIds({})).toMatchObject({
      movieTmdbIds: [900_001],
      seriesTmdbIds: [900_002],
    })
    expect(itemsOf(await client.listMyList({}))).toEqual([])
  })

  it('keeps a movie and a series with the same TMDB ID apart', async () => {
    const movie = await playableMovie('Shared Number')
    const series = await insertSeries({ tmdbId: movie.tmdbId })
    await attachFile({ episodeId: (await insertEpisode(series.id)).id })
    const client = cinemaClient(alice.headers)

    await client.addToMyList({ title: seriesRef(series) })
    expect(await client.getMyListIds({})).toMatchObject({
      movieTmdbIds: [],
      seriesTmdbIds: [movie.tmdbId],
    })
    expect(itemsOf(await client.listMyList({}))).toEqual([
      [`series:${series.id}`, true],
    ])

    await client.addToMyList({ title: movieRef(movie) })
    await client.removeFromMyList({ title: seriesRef(series) })
    expect(await client.getMyListIds({})).toMatchObject({
      movieTmdbIds: [movie.tmdbId],
      seriesTmdbIds: [],
    })
    expect(itemsOf(await client.listMyList({}))).toEqual([
      [`movie:${movie.id}`, true],
    ])
  })

  it.each<[string, TitleKey | undefined]>([
    ['a missing title', undefined],
    ['an unspecified kind', { kind: CatalogKind.UNSPECIFIED, tmdbId: 1 }],
    ['an unknown kind', { kind: 9 as CatalogKind, tmdbId: 1 }],
    ['a zero TMDB ID', { kind: CatalogKind.MOVIE, tmdbId: 0 }],
    ['a negative TMDB ID', { kind: CatalogKind.SERIES, tmdbId: -4 }],
  ])('refuses %s on add and remove', async (_name, title) => {
    const client = cinemaClient(alice.headers)
    expect(await codeOf(client.addToMyList({ title }))).toBe(
      Code.InvalidArgument,
    )
    expect(await codeOf(client.removeFromMyList({ title }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await ctx.db
        .select()
        .from(cinemaMyList)
        .where(eq(cinemaMyList.userId, alice.id)),
    ).toEqual([])
  })

  it('adds an evicted movie and a series with no files left', async () => {
    const movie = await insertMovie({ title: 'Evicted' })
    const series = await insertSeries({ title: 'Gone Show' })
    await insertEpisode(series.id)
    const client = cinemaClient(alice.headers)
    await client.addToMyList({ title: movieRef(movie) })
    await client.addToMyList({ title: seriesRef(series) })
    expect(await client.getMyListIds({})).toMatchObject({
      movieTmdbIds: [movie.tmdbId],
      seriesTmdbIds: [series.tmdbId],
    })
  })

  it('carries age rating and score when stored, and neither when not', async () => {
    const rated = await insertMovie({
      title: 'Rated',
      ageRating: 'R',
      tmdbScore: 6.5,
    })
    const plain = await insertMovie({ title: 'Plain' })
    const show = await insertSeries({ ageRating: 'TV-14', tmdbScore: 9 })
    await insertEpisode(show.id)
    const client = cinemaClient(alice.headers)
    for (const ref of [movieRef(rated), movieRef(plain), seriesRef(show)]) {
      await client.addToMyList({ title: ref })
    }

    const res = await client.listMyList({})
    const byId = Object.fromEntries(
      res.items.map(({ item }) => {
        if (item.case !== 'movie' && item.case !== 'series') {
          throw new Error('unexpected My List item')
        }
        const { id, ageRating, score } = item.value
        return [id, { ageRating, score }]
      }),
    )
    expect(byId).toEqual({
      [rated.id]: { ageRating: 'R', score: 6.5 },
      [plain.id]: { ageRating: '', score: undefined },
      [show.id]: { ageRating: 'TV-14', score: 9 },
    })
  })

  it('keeps the save of a deleted movie or series in the IDs, skipped by the list until the title is back', async () => {
    const movie = await playableMovie('Dune')
    const series = await insertSeries({ title: 'Severance' })
    await insertEpisode(series.id)
    for (const u of [alice, bob]) {
      const client = cinemaClient(u.headers)
      await client.addToMyList({ title: movieRef(movie) })
      await client.addToMyList({ title: seriesRef(series) })
    }

    await ctx.db.delete(cinemaMediaFiles)
    await ctx.db.delete(cinemaMovies).where(eq(cinemaMovies.id, movie.id))
    await ctx.db.delete(cinemaSeries).where(eq(cinemaSeries.id, series.id))

    for (const u of [alice, bob]) {
      const client = cinemaClient(u.headers)
      expect(await client.getMyListIds({})).toMatchObject({
        movieTmdbIds: [movie.tmdbId],
        seriesTmdbIds: [series.tmdbId],
      })
      expect(itemsOf(await client.listMyList({}))).toEqual([])
    }
    expect(await getMyListTitles(ctx.db, alice.id)).toEqual(
      expect.arrayContaining([
        { kind: 'movie', tmdbId: movie.tmdbId },
        { kind: 'series', tmdbId: series.tmdbId },
      ]),
    )

    // The same TMDB title joining the library again brings the save back.
    const back = await insertMovie({ title: 'Dune', tmdbId: movie.tmdbId })
    const client = cinemaClient(alice.headers)
    expect((await client.getMyListIds({})).movieTmdbIds).toEqual([back.tmdbId])
    expect(itemsOf(await client.listMyList({}))).toEqual([
      [`movie:${back.id}`, false],
    ])
  })
})

describe('ListMyList', () => {
  async function saveAt(
    u: TestUser,
    title: { movieId: string } | { seriesId: string },
    addedAt: Date,
  ): Promise<void> {
    await ctx.db.insert(cinemaMyList).values({
      userId: u.id,
      ...(await myListTitleOf(ctx.db, title)),
      addedAt,
    })
  }

  it('lists newest save first with availability', async () => {
    const playable = await playableMovie('Playable')
    const evicted = await insertMovie({ title: 'Evicted' })
    const partial = await insertSeries({ title: 'Partial' })
    await attachFile({ episodeId: (await insertEpisode(partial.id)).id })
    await insertEpisode(partial.id, { episodeNumber: 2 })
    const gone = await insertSeries({ title: 'Gone' })
    await insertEpisode(gone.id)

    const base = Date.UTC(2026, 0, 1)
    await saveAt(alice, { movieId: playable.id }, new Date(base + 1000))
    await saveAt(alice, { movieId: evicted.id }, new Date(base + 2000))
    await saveAt(alice, { seriesId: partial.id }, new Date(base + 3000))
    await saveAt(alice, { seriesId: gone.id }, new Date(base + 4000))
    await saveAt(bob, { movieId: evicted.id }, new Date(base + 5000))

    const res = await cinemaClient(alice.headers).listMyList({})
    expect(itemsOf(res)).toEqual([
      [`series:${gone.id}`, false],
      [`series:${partial.id}`, true],
      [`movie:${evicted.id}`, false],
      [`movie:${playable.id}`, true],
    ])
    expect(res.nextPageToken).toBe('')
  })

  it('fills a page past saves whose library title is gone', async () => {
    const kept = await insertMovie({ title: 'Kept' })
    const base = Date.UTC(2026, 0, 1)
    await saveAt(alice, { movieId: kept.id }, new Date(base))
    for (let i = 0; i < 3; i++) {
      await ctx.db.insert(cinemaMyList).values({
        userId: alice.id,
        kind: 'movie',
        tmdbId: 900_000 + i,
        addedAt: new Date(base + (i + 1) * 1000),
      })
    }
    const res = await cinemaClient(alice.headers).listMyList({ pageSize: 2 })
    expect(itemsOf(res)).toEqual([[`movie:${kept.id}`, false]])
    expect(res.nextPageToken).toBe('')
  })

  it('pages with no gaps or repeats when a save lands between pages', async () => {
    const base = Date.UTC(2026, 0, 1)
    const movies = []
    for (let i = 0; i < 5; i++) {
      const movie = await insertMovie({ title: `Movie ${i}` })
      movies.push(movie)
      // Two saves share a timestamp so the row ID breaks the tie.
      await saveAt(
        alice,
        { movieId: movie.id },
        new Date(base + Math.min(i, 3) * 1000),
      )
    }
    const client = cinemaClient(alice.headers)
    const first = await client.listMyList({ pageSize: 2 })
    expect(first.items).toHaveLength(2)
    expect(first.nextPageToken).not.toBe('')

    const late = await insertMovie({ title: 'Late' })
    await client.addToMyList({ title: movieRef(late) })

    const seen = itemsOf(first).map(([key]) => key)
    let token = first.nextPageToken
    while (token) {
      const page = await client.listMyList({ pageSize: 2, pageToken: token })
      seen.push(...itemsOf(page).map(([key]) => key))
      token = page.nextPageToken
    }
    expect(seen).toHaveLength(5)
    expect(new Set(seen)).toEqual(new Set(movies.map((m) => `movie:${m.id}`)))
    expect(seen).not.toContain(`movie:${late.id}`)

    const fresh = await client.listMyList({ pageSize: 1 })
    expect(itemsOf(fresh)).toEqual([[`movie:${late.id}`, false]])
  })

  it('rejects a malformed page token', async () => {
    expect(
      await codeOf(
        cinemaClient(alice.headers).listMyList({ pageToken: 'nope' }),
      ),
    ).toBe(Code.InvalidArgument)
  })
})
