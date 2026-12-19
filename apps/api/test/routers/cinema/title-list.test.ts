import { randomUUID } from 'node:crypto'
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
  TitleSort,
  type ListTitlesResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import {
  cinemaGenres,
  cinemaTitleGenres,
} from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { encodePageToken } from '#/lib/paging.js'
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
import { eq } from 'drizzle-orm'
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

function cinemaClient(
  headers?: Headers,
  options: { useHttpGet?: boolean } = {},
): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      useHttpGet: options.useHttpGet ?? false,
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

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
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
  await ctx.db.delete(cinemaTitleGenres)
  await ctx.db.delete(cinemaGenres)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
})

afterAll(async () => {
  await database.drop()
})

let nextGenreTmdbId = 1
async function insertGenre(name: string): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaGenres)
    .values({ tmdbId: nextGenreTmdbId++, name })
    .returning()
  return row!.id
}

async function tagGenre(
  genreId: string,
  title: { movieId: string } | { seriesId: string },
) {
  await ctx.db.insert(cinemaTitleGenres).values({ genreId, ...title })
}

describe('ListTitles combined list', () => {
  function titlesOf(res: ListTitlesResponse): string[] {
    return res.items.map((entry) => entry.item.value?.title ?? '')
  }

  // Movies and series with files added one second apart, oldest first, plus unplayable ones.
  async function seedMixedLibrary(): Promise<string[]> {
    const base = Date.UTC(2026, 4, 1, 0, 0, 0)
    const order = [
      ['movie', 'Alien'],
      ['series', 'Dark'],
      ['movie', 'Dune'],
      ['series', 'Dark Matter'],
      ['movie', '100% Wolf'],
    ] as const
    for (let i = 0; i < order.length; i += 1) {
      const [kind, title] = order[i]!
      const addedAt = new Date(base + i * 1000)
      if (kind === 'movie') {
        const m = await insertMovie({ title })
        await attachFile({ movieId: m.id, addedAt })
      } else {
        const s = await insertSeries({ title })
        const ep = await insertEpisode(s.id)
        await attachFile({ episodeId: ep.id, addedAt })
      }
    }
    await insertMovie({ title: 'Dune: Unplayable' })
    const unplayable = await insertSeries({ title: 'Dark Unplayable' })
    await insertEpisode(unplayable.id)
    return order.map(([, title]) => title).reverse()
  }

  it('lists movies and series together, newest file first, across pages', async () => {
    const newestFirst = await seedMixedLibrary()
    const client = cinemaClient(alice.headers)

    const collected: string[] = []
    let pageToken = ''
    do {
      const page = await client.listTitles({ pageSize: 2, pageToken })
      expect(page.items.length).toBeLessThanOrEqual(2)
      collected.push(...titlesOf(page))
      pageToken = page.nextPageToken
    } while (pageToken)
    expect(collected).toEqual(newestFirst)

    const sorted = await client.listTitles({ sort: TitleSort.RECENTLY_ADDED })
    expect(titlesOf(sorted)).toEqual(newestFirst)
    expect(sorted.person).toBeUndefined()
  })

  it('filters by kind and keeps series total size', async () => {
    await seedMixedLibrary()
    const client = cinemaClient(alice.headers)

    const movies = await client.listTitles({ kind: CatalogKind.MOVIE })
    expect(movies.items.every((e) => e.item.case === 'movie')).toBe(true)
    expect(titlesOf(movies)).toEqual(['100% Wolf', 'Dune', 'Alien'])

    const series = await client.listTitles({ kind: CatalogKind.SERIES })
    expect(titlesOf(series)).toEqual(['Dark Matter', 'Dark'])
    for (const entry of series.items) {
      expect(entry.item.case).toBe('series')
      if (entry.item.case === 'series') {
        expect(entry.item.value.totalSizeBytes).toBe(1024n)
      }
    }
  })

  it('matches titles case-insensitively with literal wildcards', async () => {
    await seedMixedLibrary()
    const client = cinemaClient(alice.headers)

    expect(titlesOf(await client.listTitles({ query: ' dArK ' }))).toEqual([
      'Dark Matter',
      'Dark',
    ])
    expect(titlesOf(await client.listTitles({ query: 'dune' }))).toEqual([
      'Dune',
    ])
    expect(titlesOf(await client.listTitles({ query: '100%' }))).toEqual([
      '100% Wolf',
    ])
    expect(
      titlesOf(
        await client.listTitles({ query: 'dark', kind: CatalogKind.MOVIE }),
      ),
    ).toEqual([])
  })

  it('rejects bad page tokens and unknown kinds', async () => {
    const client = cinemaClient(alice.headers)
    expect(await codeOf(client.listTitles({ kind: 99 as CatalogKind }))).toBe(
      Code.InvalidArgument,
    )
    expect(
      await codeOf(client.listTitles({ pageToken: 'not-valid-base64' })),
    ).toBe(Code.InvalidArgument)
    expect(
      await codeOf(
        client.listTitles({
          pageToken: encodePageToken({ createdAt: new Date(), id: 'not-uuid' }),
        }),
      ),
    ).toBe(Code.InvalidArgument)
  })

  it('answers Unimplemented for the person filter and rejects unknown sorts', async () => {
    const client = cinemaClient(alice.headers)
    expect(await codeOf(client.listTitles({ personId: randomUUID() }))).toBe(
      Code.Unimplemented,
    )
    expect(await codeOf(client.listTitles({ sort: 99 as TitleSort }))).toBe(
      Code.InvalidArgument,
    )
  })

  describe('genre filter', () => {
    // Genre Sci-Fi holds Alien, Dark, and Dark Matter; Horror holds Alien and an evicted movie.
    async function seedGenres() {
      await seedMixedLibrary()
      const sciFi = await insertGenre('Sci-Fi')
      const horror = await insertGenre('Horror')
      const byTitle = async (title: string) => {
        const [movie] = await ctx.db
          .select()
          .from(cinemaMovies)
          .where(eq(cinemaMovies.title, title))
        if (movie) return { movieId: movie.id }
        const [series] = await ctx.db
          .select()
          .from(cinemaSeries)
          .where(eq(cinemaSeries.title, title))
        return { seriesId: series!.id }
      }
      for (const title of ['Alien', 'Dark', 'Dark Matter']) {
        await tagGenre(sciFi, await byTitle(title))
      }
      await tagGenre(horror, await byTitle('Alien'))
      await tagGenre(horror, await byTitle('Dune: Unplayable'))
      return { sciFi, horror }
    }

    it('keeps only titles in the genre, newest first', async () => {
      const { sciFi, horror } = await seedGenres()
      const client = cinemaClient(alice.headers)
      expect(titlesOf(await client.listTitles({ genreId: sciFi }))).toEqual([
        'Dark Matter',
        'Dark',
        'Alien',
      ])
      expect(titlesOf(await client.listTitles({ genreId: horror }))).toEqual([
        'Alien',
      ])
    })

    it('combines with the kind filter and the title query', async () => {
      const { sciFi } = await seedGenres()
      const client = cinemaClient(alice.headers)
      expect(
        titlesOf(
          await client.listTitles({
            genreId: sciFi,
            kind: CatalogKind.SERIES,
          }),
        ),
      ).toEqual(['Dark Matter', 'Dark'])
      expect(
        titlesOf(await client.listTitles({ genreId: sciFi, query: 'matter' })),
      ).toEqual(['Dark Matter'])
      expect(
        titlesOf(
          await client.listTitles({
            genreId: sciFi,
            kind: CatalogKind.MOVIE,
            query: 'dark',
          }),
        ),
      ).toEqual([])
    })

    it('pages through the filtered list', async () => {
      const { sciFi } = await seedGenres()
      const client = cinemaClient(alice.headers)
      const collected: string[] = []
      let pageToken = ''
      do {
        const page = await client.listTitles({
          genreId: sciFi,
          pageSize: 2,
          pageToken,
        })
        collected.push(...titlesOf(page))
        pageToken = page.nextPageToken
      } while (pageToken)
      expect(collected).toEqual(['Dark Matter', 'Dark', 'Alien'])
    })

    it('leaves out evicted titles', async () => {
      const { sciFi } = await seedGenres()
      await ctx.db
        .delete(cinemaMediaFiles)
        .where(
          eq(
            cinemaMediaFiles.movieId,
            (
              await ctx.db
                .select()
                .from(cinemaMovies)
                .where(eq(cinemaMovies.title, 'Alien'))
            )[0]!.id,
          ),
        )
      const client = cinemaClient(alice.headers)
      expect(titlesOf(await client.listTitles({ genreId: sciFi }))).toEqual([
        'Dark Matter',
        'Dark',
      ])
    })

    it('returns nothing for an unknown genre and rejects a malformed ID', async () => {
      await seedGenres()
      const client = cinemaClient(alice.headers)
      expect(
        (await client.listTitles({ genreId: randomUUID() })).items,
      ).toEqual([])
      expect(await codeOf(client.listTitles({ genreId: 'nope' }))).toBe(
        Code.InvalidArgument,
      )
    })
  })
})

describe('ListTitles sorts', () => {
  interface Seeded {
    id: string
    title: string
  }

  // A movie and a series share the title Dune, its year, its score and its file time, so only
  // the ID tells them apart. Babylon 5 and The Matrix have no score, Zodiac no year, and
  // eXistenZ checks that case is ignored.
  async function seedSortLibrary() {
    const base = Date.UTC(2026, 4, 1, 0, 0, 0)
    const at = (seconds: number) => new Date(base + seconds * 1000)
    const movie = async (
      title: string,
      releaseYear: number | null,
      tmdbScore: number | null,
      addedAt: Date,
    ): Promise<Seeded> => {
      const m = await insertMovie({ title, releaseYear, tmdbScore })
      await attachFile({ movieId: m.id, addedAt })
      return { id: m.id, title }
    }
    const series = async (
      title: string,
      firstAirYear: number | null,
      tmdbScore: number | null,
      addedAt: Date,
    ): Promise<Seeded> => {
      const s = await insertSeries({ title, firstAirYear, tmdbScore })
      const ep = await insertEpisode(s.id)
      await attachFile({ episodeId: ep.id, addedAt })
      return { id: s.id, title }
    }
    const alien = await movie('Alien', 1979, 8.1, at(1))
    const andor = await series('Andor', 2022, 8.4, at(6))
    const babylon = await series('Babylon 5', 1993, null, at(2))
    const duneMovie = await movie('Dune', 2021, 7.8, at(4))
    const duneSeries = await series('Dune', 2021, 7.8, at(4))
    const education = await movie('An Education', 2009, 7.0, at(3))
    const matrix = await movie('The Matrix', 1999, null, at(5))
    const zodiac = await movie('Zodiac', null, 7.7, at(0))
    const existenz = await movie('eXistenZ', 1999, 6.8, at(7))
    await insertMovie({ title: 'Aardvark Unplayable', tmdbScore: 9.9 })
    const dunes = [duneMovie, duneSeries].sort((a, b) => (a.id < b.id ? -1 : 1))
    return {
      titles: { alien, duneSeries, existenz, matrix },
      [TitleSort.RECENTLY_ADDED]: [
        existenz,
        andor,
        matrix,
        ...dunes,
        education,
        babylon,
        alien,
        zodiac,
      ],
      [TitleSort.TITLE]: [
        alien,
        andor,
        babylon,
        ...dunes,
        education,
        existenz,
        matrix,
        zodiac,
      ],
      [TitleSort.YEAR]: [
        andor,
        ...dunes,
        education,
        existenz,
        matrix,
        babylon,
        alien,
        zodiac,
      ],
      [TitleSort.SCORE]: [
        andor,
        alien,
        ...dunes,
        zodiac,
        education,
        existenz,
        babylon,
        matrix,
      ],
    }
  }

  async function collectIds(request: {
    sort: TitleSort
    pageSize: number
    genreId?: string
    query?: string
  }): Promise<string[]> {
    const client = cinemaClient(alice.headers)
    const ids: string[] = []
    let pageToken = ''
    do {
      const page = await client.listTitles({ ...request, pageToken })
      expect(page.items.length).toBeLessThanOrEqual(request.pageSize)
      ids.push(...page.items.map((entry) => entry.item.value?.id ?? ''))
      pageToken = page.nextPageToken
    } while (pageToken)
    return ids
  }

  const sorts = [
    ['recently added', TitleSort.RECENTLY_ADDED],
    ['title', TitleSort.TITLE],
    ['year', TitleSort.YEAR],
    ['score', TitleSort.SCORE],
  ] as const

  it('refuses a forged token whose values Postgres cannot take', async () => {
    await seedSortLibrary()
    const client = cinemaClient(alice.headers)
    const first = await client.listTitles({ sort: TitleSort.YEAR, pageSize: 2 })
    const token = JSON.parse(
      Buffer.from(first.nextPageToken, 'base64url').toString('utf8'),
    )
    const forged = [
      { ...token, v: 1e12 },
      { ...token, t: 'a\u0000b' },
    ]
    for (const body of forged) {
      const pageToken = Buffer.from(JSON.stringify(body)).toString('base64url')
      expect(
        await codeOf(
          client.listTitles({ sort: TitleSort.YEAR, pageSize: 2, pageToken }),
        ),
      ).toBe(Code.InvalidArgument)
    }
    const recent = await client.listTitles({ pageSize: 2 })
    const recentToken = JSON.parse(
      Buffer.from(recent.nextPageToken, 'base64url').toString('utf8'),
    )
    const yearZero = Buffer.from(
      JSON.stringify({ ...recentToken, v: '0000-01-01T00:00:00.000Z' }),
    ).toString('base64url')
    expect(
      await codeOf(client.listTitles({ pageSize: 2, pageToken: yearZero })),
    ).toBe(Code.InvalidArgument)
  })

  for (const [name, sort] of sorts) {
    it(`orders by ${name} across pages of every size, ties by title then ID`, async () => {
      const expected = (await seedSortLibrary())[sort].map((t) => t.id)
      for (const pageSize of [1, 2, 3, 100]) {
        expect(await collectIds({ sort, pageSize })).toEqual(expected)
      }
    })
  }

  it('pages a sort combined with the genre filter and the title query', async () => {
    const { titles } = await seedSortLibrary()
    const genreId = await insertGenre('Sci-Fi')
    for (const title of [titles.alien, titles.existenz, titles.matrix]) {
      await tagGenre(genreId, { movieId: title.id })
    }
    await tagGenre(genreId, { seriesId: titles.duneSeries.id })
    const sort = TitleSort.TITLE
    expect(await collectIds({ sort, pageSize: 1, genreId })).toEqual(
      [titles.alien, titles.duneSeries, titles.existenz, titles.matrix].map(
        (t) => t.id,
      ),
    )
    expect(
      await collectIds({ sort, pageSize: 1, genreId, query: 'i' }),
    ).toEqual([titles.alien, titles.existenz, titles.matrix].map((t) => t.id))
  })

  it('treats an unspecified sort as recently added, with the same tokens', async () => {
    const expected = (await seedSortLibrary())[TitleSort.RECENTLY_ADDED]
    const client = cinemaClient(alice.headers)
    const first = await client.listTitles({ pageSize: 3 })
    expect(first.items.map((e) => e.item.value?.id)).toEqual(
      expected.slice(0, 3).map((t) => t.id),
    )
    const next = await client.listTitles({
      sort: TitleSort.RECENTLY_ADDED,
      pageSize: 3,
      pageToken: first.nextPageToken,
    })
    expect(next.items.map((e) => e.item.value?.id)).toEqual(
      expected.slice(3, 6).map((t) => t.id),
    )
  })

  it('refuses a token reused with another sort or filter', async () => {
    await seedSortLibrary()
    const genreId = await insertGenre('Drama')
    const client = cinemaClient(alice.headers)
    const first = await client.listTitles({
      sort: TitleSort.TITLE,
      pageSize: 2,
    })
    const pageToken = first.nextPageToken
    expect(pageToken).not.toBe('')
    expect(
      await codeOf(
        client.listTitles({ sort: TitleSort.TITLE, pageSize: 2, pageToken }),
      ),
    ).toBe('ok')
    const reused = [
      { sort: TitleSort.YEAR },
      { sort: TitleSort.RECENTLY_ADDED },
      { sort: TitleSort.TITLE, kind: CatalogKind.MOVIE },
      { sort: TitleSort.TITLE, query: 'a' },
      { sort: TitleSort.TITLE, genreId },
    ]
    for (const request of reused) {
      expect(
        await codeOf(client.listTitles({ ...request, pageSize: 2, pageToken })),
      ).toBe(Code.InvalidArgument)
    }
  })
})

describe('ListGenres', () => {
  it('lists genres with a playable title by name, and skips fully evicted ones', async () => {
    const zombie = await insertGenre('Zombie')
    const action = await insertGenre('Action')
    const drama = await insertGenre('Drama')
    await insertGenre('Empty')
    const playableMovie = await insertMovie({ title: 'Playable' })
    await attachFile({ movieId: playableMovie.id })
    const show = await insertSeries({ title: 'Show' })
    await attachFile({ episodeId: (await insertEpisode(show.id)).id })
    const evicted = await insertMovie({ title: 'Evicted' })
    await tagGenre(zombie, { movieId: playableMovie.id })
    await tagGenre(action, { seriesId: show.id })
    await tagGenre(drama, { movieId: evicted.id })

    const res = await cinemaClient(alice.headers).listGenres({})
    expect(res.genres.map((g) => [g.id, g.name])).toEqual([
      [action, 'Action'],
      [zombie, 'Zombie'],
    ])
  })

  it('requires Cinema access', async () => {
    expect(await codeOf(cinemaClient().listGenres({}))).toBe(
      Code.Unauthenticated,
    )
    expect(
      await codeOf(cinemaClient(photosOnlyUser.headers).listGenres({})),
    ).toBe(Code.PermissionDenied)
  })
})
