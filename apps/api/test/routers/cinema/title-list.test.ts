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
  CrewRole,
  TitleSort,
  type ListTitlesResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  getTitlesPage,
  type TitleListEntry,
} from '#/data/cinema/get-title-list.js'
import type { TitleCursor } from '#/data/cinema/title-sort.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import {
  cinemaCredits,
  cinemaGenres,
  cinemaPeople,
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
  claimObject,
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
  await ctx.db.delete(cinemaPeople)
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

  it('rejects unknown sorts', async () => {
    const client = cinemaClient(alice.headers)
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

let nextPersonTmdbId = 1
async function insertPerson(
  name: string,
  photoObjectId: string | null = null,
): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaPeople)
    .values({ tmdbId: nextPersonTmdbId++, name, photoObjectId })
    .returning()
  return row!.id
}

async function credit(
  personId: string,
  title: { movieId: string } | { seriesId: string },
  role: 'cast' | 'director' | 'creator',
  character: string | null = null,
) {
  await ctx.db
    .insert(cinemaCredits)
    .values({ personId, ...title, role, character, position: 0 })
}

// Alien and Dune are movies, Dark and Dark Matter series, each playable and added in that
// order, plus one evicted movie and one evicted series.
async function seedCredits() {
  const base = Date.UTC(2026, 4, 1, 0, 0, 0)
  const alien = await insertMovie({ title: 'Alien' })
  await attachFile({ movieId: alien.id, addedAt: new Date(base) })
  const dark = await insertSeries({ title: 'Dark' })
  await attachFile({
    episodeId: (await insertEpisode(dark.id)).id,
    addedAt: new Date(base + 1000),
  })
  const dune = await insertMovie({ title: 'Dune' })
  await attachFile({ movieId: dune.id, addedAt: new Date(base + 2000) })
  const darkMatter = await insertSeries({ title: 'Dark Matter' })
  await attachFile({
    episodeId: (await insertEpisode(darkMatter.id)).id,
    addedAt: new Date(base + 3000),
  })
  const evictedMovie = await insertMovie({ title: 'Evicted Movie' })
  const evictedSeries = await insertSeries({ title: 'Evicted Series' })
  await insertEpisode(evictedSeries.id)

  const photo = await claimObject()
  const weaver = await insertPerson('Sigourney Weaver', photo)
  await credit(weaver, { movieId: alien.id }, 'cast', 'Ripley')
  await credit(weaver, { movieId: alien.id }, 'director')
  await credit(weaver, { seriesId: dark.id }, 'cast')
  await credit(weaver, { movieId: evictedMovie.id }, 'cast')
  const villeneuve = await insertPerson('Denis Villeneuve')
  await credit(villeneuve, { movieId: dune.id }, 'director')
  const darko = await insertPerson('Darko Peric')
  await credit(darko, { movieId: alien.id }, 'cast')
  await credit(darko, { seriesId: dark.id }, 'cast')
  await credit(darko, { seriesId: evictedSeries.id }, 'creator')
  return { weaver, villeneuve, photo }
}

function titlesOfPage(res: ListTitlesResponse): string[] {
  return res.items.map((entry) => entry.item.value?.title ?? '')
}

describe('ListTitles person filter', () => {
  it('lists each title the person is credited on once, and echoes the person', async () => {
    const { weaver } = await seedCredits()
    const client = cinemaClient(alice.headers)

    const res = await client.listTitles({ personId: weaver })
    expect(titlesOfPage(res)).toEqual(['Dark', 'Alien'])
    expect(res.person?.id).toBe(weaver)
    expect(res.person?.name).toBe('Sigourney Weaver')
    expect(res.person?.photoUrl).not.toBe('')

    expect(
      titlesOfPage(
        await client.listTitles({ personId: weaver, kind: CatalogKind.MOVIE }),
      ),
    ).toEqual(['Alien'])
  })

  it('says what the person did on each title, and nothing without the filter', async () => {
    const { weaver, villeneuve } = await seedCredits()
    const client = cinemaClient(alice.headers)

    const res = await client.listTitles({ personId: weaver })
    expect(
      res.items.map(({ personCredit }) => ({
        cast: personCredit?.cast,
        character: personCredit?.character,
        crewRoles: personCredit?.crewRoles,
      })),
    ).toEqual([
      // Dark: cast with no character name.
      { cast: true, character: '', crewRoles: [] },
      // Alien: cast and director at once.
      { cast: true, character: 'Ripley', crewRoles: [CrewRole.DIRECTOR] },
    ])

    const directed = await client.listTitles({ personId: villeneuve })
    expect(directed.items[0]?.personCredit).toMatchObject({
      cast: false,
      character: '',
      crewRoles: [CrewRole.DIRECTOR],
    })

    const all = await client.listTitles({})
    expect(all.items.every((item) => item.personCredit === undefined)).toBe(
      true,
    )
  })

  it('pages through the filtered list and echoes the person on every page', async () => {
    const { weaver } = await seedCredits()
    const client = cinemaClient(alice.headers)
    const collected: string[] = []
    let pageToken = ''
    do {
      const page = await client.listTitles({
        personId: weaver,
        pageSize: 1,
        pageToken,
      })
      expect(page.person?.name).toBe('Sigourney Weaver')
      collected.push(...titlesOfPage(page))
      pageToken = page.nextPageToken
    } while (pageToken)
    expect(collected).toEqual(['Dark', 'Alien'])
  })

  it('returns an empty list for an unknown person and rejects a malformed one', async () => {
    await seedCredits()
    const client = cinemaClient(alice.headers)
    const res = await client.listTitles({ personId: randomUUID() })
    expect(res.items).toEqual([])
    expect(res.person).toBeUndefined()
    expect(res.nextPageToken).toBe('')
    expect(await codeOf(client.listTitles({ personId: 'not-a-uuid' }))).toBe(
      Code.InvalidArgument,
    )
  })

  it('refuses a token issued for another person', async () => {
    const { weaver, villeneuve } = await seedCredits()
    const client = cinemaClient(alice.headers)
    const first = await client.listTitles({ personId: weaver, pageSize: 1 })
    expect(
      await codeOf(
        client.listTitles({
          personId: villeneuve,
          pageSize: 1,
          pageToken: first.nextPageToken,
        }),
      ),
    ).toBe(Code.InvalidArgument)
  })
})

describe('ListTitles search by cast and crew', () => {
  it('finds titles by a cast name and by a director name', async () => {
    await seedCredits()
    const client = cinemaClient(alice.headers)
    expect(titlesOfPage(await client.listTitles({ query: 'weaver' }))).toEqual([
      'Dark',
      'Alien',
    ])
    expect(
      titlesOfPage(await client.listTitles({ query: 'VILLENEUVE' })),
    ).toEqual(['Dune'])
  })

  it('lists title matches before person-only matches, each in the chosen sort', async () => {
    await seedCredits()
    const client = cinemaClient(alice.headers)
    // Dark matches by title and by Darko, so it is listed once, with the title matches.
    expect(
      titlesOfPage(
        await client.listTitles({ query: 'dark', sort: TitleSort.TITLE }),
      ),
    ).toEqual(['Dark', 'Dark Matter', 'Alien'])
    expect(titlesOfPage(await client.listTitles({ query: 'dark' }))).toEqual([
      'Dark Matter',
      'Dark',
      'Alien',
    ])
    expect(titlesOfPage(await client.listTitles({ query: 'alien' }))).toEqual([
      'Alien',
    ])
  })

  it('pages across the two match groups', async () => {
    await seedCredits()
    const client = cinemaClient(alice.headers)
    for (const sort of [TitleSort.TITLE, TitleSort.RECENTLY_ADDED]) {
      const collected: string[] = []
      let pageToken = ''
      do {
        const page = await client.listTitles({
          query: 'dark',
          sort,
          pageSize: 1,
          pageToken,
        })
        collected.push(...titlesOfPage(page))
        pageToken = page.nextPageToken
      } while (pageToken)
      expect(collected).toEqual(
        sort === TitleSort.TITLE
          ? ['Dark', 'Dark Matter', 'Alien']
          : ['Dark Matter', 'Dark', 'Alien'],
      )
    }
  })
})

describe('title list data function', () => {
  function titleOf({ entry }: { entry: TitleListEntry }): string {
    return entry.kind === 'movie' ? entry.movie.title : entry.series.title
  }

  function addedAtOf({ entry }: { entry: TitleListEntry }): Date | null {
    return entry.kind === 'movie' ? entry.movie.addedAt : entry.series.addedAt
  }

  const base = {
    sort: 'recent' as const,
    limit: 100,
    kinds: { movies: true, series: true },
  }

  it('lists evicted titles last, not available, only when asked', async () => {
    await seedCredits()
    const userId = alice.id

    const off = await getTitlesPage(ctx.db, { ...base, userId })
    expect(off.map(titleOf)).toEqual(['Dark Matter', 'Dune', 'Dark', 'Alien'])

    const on = await getTitlesPage(ctx.db, {
      ...base,
      userId,
      includeEvicted: true,
    })
    expect(on.map(titleOf)).toEqual([
      'Dark Matter',
      'Dune',
      'Dark',
      'Alien',
      'Evicted Movie',
      'Evicted Series',
    ])
    expect(on.slice(4).map(addedAtOf)).toEqual([null, null])
    expect(on.slice(0, 4).every((row) => addedAtOf(row) !== null)).toBe(true)
  })

  it('counts only playable episodes of partly and fully evicted series', async () => {
    const partly = await insertSeries({ title: 'Partly' })
    await attachFile({ episodeId: (await insertEpisode(partly.id)).id })
    await insertEpisode(partly.id, { episodeNumber: 2 })
    const fully = await insertSeries({ title: 'Fully' })
    await insertEpisode(fully.id)
    await insertEpisode(fully.id, { episodeNumber: 2 })
    const counts = (rows: { entry: TitleListEntry }[]) =>
      rows.map(({ entry }) =>
        entry.kind === 'series'
          ? [
              entry.series.title,
              entry.series.totalEpisodeCount,
              entry.series.totalSizeBytes,
              entry.series.addedAt !== null,
            ]
          : [],
      )
    const series = { ...base, kinds: { movies: false, series: true } }

    expect(
      counts(await getTitlesPage(ctx.db, { ...series, userId: alice.id })),
    ).toEqual([['Partly', 1, 1024n, true]])
    expect(
      counts(
        await getTitlesPage(ctx.db, {
          ...series,
          userId: alice.id,
          includeEvicted: true,
        }),
      ),
    ).toEqual([
      ['Partly', 1, 1024n, true],
      ['Fully', 0, 0n, false],
    ])
  })

  it('trims the text query and lists every title for a blank one', async () => {
    await seedCredits()
    const userId = alice.id
    const all = await getTitlesPage(ctx.db, { ...base, userId })
    expect(
      (await getTitlesPage(ctx.db, { ...base, userId, query: '   ' })).map(
        titleOf,
      ),
    ).toEqual(all.map(titleOf))
    expect(
      (await getTitlesPage(ctx.db, { ...base, userId, query: ' dune ' })).map(
        titleOf,
      ),
    ).toEqual(['Dune'])
  })

  it('applies search and the person filter to evicted titles too', async () => {
    const { weaver } = await seedCredits()
    const userId = alice.id
    const search = await getTitlesPage(ctx.db, {
      ...base,
      userId,
      query: 'dark',
      includeEvicted: true,
    })
    expect(search.map(titleOf)).toEqual([
      'Dark Matter',
      'Dark',
      'Alien',
      'Evicted Series',
    ])
    const person = await getTitlesPage(ctx.db, {
      ...base,
      userId,
      personId: weaver,
      includeEvicted: true,
    })
    expect(person.map(titleOf)).toEqual(['Dark', 'Alien', 'Evicted Movie'])
  })

  it('pages through evicted titles one at a time', async () => {
    await seedCredits()
    for (const sort of ['recent', 'title', 'year', 'score'] as const) {
      const all = await getTitlesPage(ctx.db, {
        ...base,
        sort,
        userId: alice.id,
        includeEvicted: true,
      })
      const collected: string[] = []
      let after: TitleCursor | undefined
      for (;;) {
        const page = await getTitlesPage(ctx.db, {
          ...base,
          sort,
          userId: alice.id,
          includeEvicted: true,
          limit: 1,
          after,
        })
        if (page.length === 0) break
        collected.push(titleOf(page[0]!))
        after = page[0]!.cursor
      }
      expect(collected).toEqual(all.map(titleOf))
      expect(collected).toHaveLength(6)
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
