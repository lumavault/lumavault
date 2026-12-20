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
  type SearchTitlesResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaCredits, cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  TmdbError,
  type TmdbMediaKind,
  type TmdbSearchResult,
} from '#/lib/tmdb/index.js'
import { SEARCH_LIBRARY_EXTRAS } from '#/routers/cinema/constants.js'
import { RPC_PREFIX } from '#/routes.js'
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
let photosOnlyUser: TestUser

const {
  makeUserInHousehold,
  insertMovie,
  insertSeries,
  insertEpisode,
  attachFile,
} = cinemaSeed(() => ctx)

// What the fake TMDB search returns, whether it fails, and every search it got.
let tmdbHits: TmdbSearchResult[]
let tmdbFailure: TmdbError | null
let tmdbSearches: { query: string; kind: TmdbMediaKind | undefined }[]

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

function search(query: string, kind = CatalogKind.UNSPECIFIED) {
  return cinemaClient(alice.headers).searchTitles({ query, kind })
}

// Each item as kind:title with its available flag, in response order. Outside titles are never
// available.
function itemsOf(res: SearchTitlesResponse): [string, boolean][] {
  return res.items.map(({ item }) => {
    switch (item.case) {
      case 'movie':
        return [`movie:${item.value.title}`, item.value.available]
      case 'series':
        return [`series:${item.value.title}`, item.value.available]
      case 'outsideTitle':
        return [`outside:${item.value.title}`, false]
      default:
        throw new Error('unexpected search item')
    }
  })
}

function hit(
  kind: TmdbMediaKind,
  tmdbId: number,
  title: string,
): TmdbSearchResult {
  return {
    tmdbId,
    kind,
    title,
    overview: '',
    releaseYear: 2020,
    posterPath: null,
    backdropPath: null,
  }
}

let fileTime = Date.UTC(2026, 4, 1)
// Each call adds its file one second after the last, so later titles are newer.
function nextAddedAt(): Date {
  fileTime += 1000
  return new Date(fileTime)
}

async function playableMovie(title: string, tmdbId?: number) {
  const movie = await insertMovie({ title, ...(tmdbId ? { tmdbId } : {}) })
  await attachFile({ movieId: movie.id, addedAt: nextAddedAt() })
  return movie
}

async function playableSeries(title: string, tmdbId?: number) {
  const series = await insertSeries({ title, ...(tmdbId ? { tmdbId } : {}) })
  const episode = await insertEpisode(series.id)
  await attachFile({ episodeId: episode.id, addedAt: nextAddedAt() })
  return series
}

let nextPersonTmdbId = 1
async function creditPerson(
  name: string,
  title: { movieId: string } | { seriesId: string },
): Promise<string> {
  const [person] = await ctx.db
    .insert(cinemaPeople)
    .values({ tmdbId: nextPersonTmdbId++, name })
    .returning()
  await ctx.db
    .insert(cinemaCredits)
    .values({ personId: person!.id, ...title, role: 'cast', position: 0 })
  return person!.id
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  ctx.tmdb = fakeTmdbClient({
    search: async (query, kind) => {
      tmdbSearches.push({ query, kind })
      if (tmdbFailure) {
        throw tmdbFailure
      }
      return tmdbHits.filter((h) => !kind || h.kind === kind)
    },
  })
  app = createApp(ctx, await loadModules())
  alice = await makeUserInHousehold('alice@example.com', 'Alice Home', [
    'cinema',
  ])
  photosOnlyUser = await makeUserInHousehold(
    'photos@example.com',
    'Photos Only',
    ['photos'],
  )
})

beforeEach(async () => {
  tmdbHits = []
  tmdbFailure = null
  tmdbSearches = []
  await ctx.db.delete(cinemaPeople)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
})

afterAll(async () => {
  await database.drop()
})

describe('SearchTitles', () => {
  it('needs Cinema access', async () => {
    const err = await cinemaClient(photosOnlyUser.headers)
      .searchTitles({ query: 'dune' })
      .catch((e: unknown) => ConnectError.from(e))
    expect(err).toBeInstanceOf(ConnectError)
    expect((err as ConnectError).code).toBe(Code.PermissionDenied)
  })

  it('returns nothing for a query under 2 characters, without asking TMDB', async () => {
    await playableMovie('Dune')
    const res = await search(' d ')
    expect(res.items).toEqual([])
    expect(res.outsideTitlesMissing).toBe(false)
    expect(tmdbSearches).toEqual([])
  })

  it('rejects an unknown kind', async () => {
    const err = await search('dune', 99 as CatalogKind).catch((e: unknown) =>
      ConnectError.from(e),
    )
    expect((err as ConnectError).code).toBe(Code.InvalidArgument)
  })

  it('puts library titles at their TMDB place once, then title matches, then person-only matches', async () => {
    await playableMovie('Dune', 438631)
    // Evicted: in the library, but its only file is gone.
    const evicted = await insertSeries({
      title: 'Dune: Prophecy',
      tmdbId: 90228,
    })
    await insertEpisode(evicted.id)
    await playableMovie('Dune Drifter')
    await playableSeries('Dune Diaries')
    const byPerson = await playableMovie('Arrival')
    await creditPerson('Denis Dunemaker', { movieId: byPerson.id })
    tmdbHits = [
      hit('movie', 999, 'Dune (1984)'),
      hit('movie', 438631, 'Dune'),
      hit('series', 90228, 'Dune: Prophecy'),
    ]

    const res = await search('dune')

    expect(itemsOf(res)).toEqual([
      ['outside:Dune (1984)', false],
      ['movie:Dune', true],
      ['series:Dune: Prophecy', false],
      ['series:Dune Diaries', true],
      ['movie:Dune Drifter', true],
      ['movie:Arrival', true],
    ])
    expect(res.outsideTitlesMissing).toBe(false)
    expect(res.moreLibraryTitles).toBe(false)
    expect(res.person?.name).toBe('Denis Dunemaker')
    expect(tmdbSearches).toEqual([{ query: 'dune', kind: undefined }])
  })

  it('sets the person only when exactly one credited person matches', async () => {
    const movie = await playableMovie('Arrival')
    await creditPerson('Amy Adams', { movieId: movie.id })
    expect((await search('adams')).person?.name).toBe('Amy Adams')

    await creditPerson('Ansel Adams', { movieId: movie.id })
    expect((await search('adams')).person).toBeUndefined()
  })

  it('counts only people credited on titles of the searched type', async () => {
    const movie = await playableMovie('Arrival')
    const series = await playableSeries('Fargo')
    await creditPerson('Amy Adams', { movieId: movie.id })
    await creditPerson('Ansel Adams', { seriesId: series.id })

    expect((await search('adams', CatalogKind.MOVIE)).person?.name).toBe(
      'Amy Adams',
    )
    expect((await search('adams', CatalogKind.SERIES)).person?.name).toBe(
      'Ansel Adams',
    )
  })

  it('filters by type in both TMDB and the library', async () => {
    await playableMovie('Dark Waters')
    await playableSeries('Dark')
    tmdbHits = [hit('movie', 1, 'Dark Star'), hit('series', 2, 'Dark Winds')]

    const movies = await search('dark', CatalogKind.MOVIE)
    expect(itemsOf(movies)).toEqual([
      ['outside:Dark Star', false],
      ['movie:Dark Waters', true],
    ])

    const series = await search('dark', CatalogKind.SERIES)
    expect(itemsOf(series)).toEqual([
      ['outside:Dark Winds', false],
      ['series:Dark', true],
    ])
    expect(tmdbSearches.map((s) => s.kind)).toEqual(['movie', 'series'])
  })

  it.each([
    ['fails', new TmdbError('unavailable', 'down')],
    ['rate-limits', new TmdbError('rate_limited', 'slow down')],
    ['has no key', new TmdbError('not_configured', 'no key')],
  ])('returns the library part with the flag when TMDB %s', async (_, err) => {
    await playableMovie('Dune')
    tmdbFailure = err

    const res = await search('dune')

    expect(itemsOf(res)).toEqual([['movie:Dune', true]])
    expect(res.outsideTitlesMissing).toBe(true)
  })

  it('caps library extras and says more follow', async () => {
    await playableMovie('Star 0', 777)
    for (let i = 1; i <= SEARCH_LIBRARY_EXTRAS + 1; i += 1) {
      await playableMovie(`Star ${i}`)
    }
    tmdbHits = [hit('movie', 777, 'Star 0')]

    const res = await search('star')

    // The TMDB hit, then the 30 newest extras; the oldest extra is cut.
    expect(res.items).toHaveLength(SEARCH_LIBRARY_EXTRAS + 1)
    expect(itemsOf(res)[0]).toEqual(['movie:Star 0', true])
    expect(itemsOf(res).map(([key]) => key)).not.toContain('movie:Star 1')
    expect(res.moreLibraryTitles).toBe(true)

    tmdbHits = []
    const exact = await search('star 3')
    expect(exact.moreLibraryTitles).toBe(false)
  })
})
