import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CinemaService,
  ShelfKind,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getGenreTitleCounts } from '#/data/cinema/genre/get-genre-title-counts.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import {
  cinemaGenres,
  cinemaMyList,
  cinemaTitleGenres,
} from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import {
  continueWatchingOf,
  recentlyAddedOf,
  shelfItems,
} from '#test/support/cinema-home.js'
import { cinemaSeed, myListTitleOf } from '#test/support/cinema.js'
import { createTestContext, type TestUser } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser

const {
  makeUserInHousehold,
  insertMovie,
  insertSeries,
  insertEpisode,
  attachFile,
  setProgress,
} = cinemaSeed(() => ctx)

function cinemaClient(
  headers: Headers,
  target: Hono = app,
): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      fetch: async (input, init) => target.request(new Request(input, init)),
      interceptors: [
        (next) => (req) => {
          headers.forEach((value, key) => req.header.set(key, value))
          return next(req)
        },
      ],
    }),
  )
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())

  alice = await makeUserInHousehold('alice@example.com', 'Alice Home', [
    'cinema',
  ])
  bob = await makeUserInHousehold('bob@example.com', 'Bob Home', [
    'photos',
    'cinema',
  ])
})

beforeEach(async () => {
  await ctx.db.delete(cinemaWatchProgress)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(cinemaGenres)
})

type TitleId = { movieId: string } | { seriesId: string }

const minute = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes))

async function saveToMyList(userId: string, title: TitleId, addedAt: Date) {
  await ctx.db
    .insert(cinemaMyList)
    .values({ userId, ...(await myListTitleOf(ctx.db, title)), addedAt })
}

let nextGenreTmdbId = 1
async function insertGenre(name: string): Promise<string> {
  const [row] = await ctx.db
    .insert(cinemaGenres)
    .values({ tmdbId: nextGenreTmdbId++, name })
    .returning()
  return row!.id
}

async function tagGenre(genreId: string, title: TitleId) {
  await ctx.db.insert(cinemaTitleGenres).values({ genreId, ...title })
}

// Adds count playable movies in the genre, added at minutes start, start + 1, and so on.
async function insertGenreMovies(genreId: string, count: number, start = 0) {
  const ids: string[] = []
  for (let i = 0; i < count; i += 1) {
    const movie = await insertMovie({ title: `Movie ${start + i}` })
    await attachFile({ movieId: movie.id, addedAt: minute(start + i) })
    await tagGenre(genreId, { movieId: movie.id })
    ids.push(movie.id)
  }
  return ids
}

function itemTitles(items: ReturnType<typeof shelfItems>): string[] {
  return items.map((entry) =>
    entry.item.case === 'movie' || entry.item.case === 'series'
      ? entry.item.value.title
      : '',
  )
}

afterAll(async () => {
  await database.drop()
})

describe('GetHome heroes, recently added, and Continue Watching', () => {
  it('orders recently added by media file addedAt, caps heroes at 5, and isolates Continue Watching per user', async () => {
    const t = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes))

    // Create 6 playable titles so hero cap of 5 is exercised.
    const movies = []
    for (let i = 1; i <= 5; i += 1) {
      const m = await insertMovie({ title: `Movie ${i}` })
      await attachFile({ movieId: m.id, addedAt: t(i * 10) })
      movies.push(m)
    }

    const show = await insertSeries({ title: 'Andor' })
    const s1e1 = await insertEpisode(show.id, {
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'E1',
    })
    const s1e2 = await insertEpisode(show.id, {
      seasonNumber: 1,
      episodeNumber: 2,
      title: 'E2',
    })
    const s1e3Missing = await insertEpisode(show.id, {
      seasonNumber: 1,
      episodeNumber: 3,
      title: 'E3 Missing',
    })
    const s2e1 = await insertEpisode(show.id, {
      seasonNumber: 2,
      episodeNumber: 1,
      title: 'S2 E1',
    })
    await attachFile({ episodeId: s1e1.id, addedAt: t(5) })
    await attachFile({ episodeId: s1e2.id, addedAt: t(15) })
    // s1e3Missing intentionally has no file.
    await attachFile({ episodeId: s2e1.id, addedAt: t(60) })

    // Second show where Alice finished the finale (must not appear in Continue Watching).
    const finishedShow = await insertSeries({ title: 'Mini Series' })
    const onlyEp = await insertEpisode(finishedShow.id, {
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Finale',
    })
    await attachFile({ episodeId: onlyEp.id, addedAt: t(1) })

    // Alice: in-progress on Movie 1 at T=100, finished S1E2 of Andor at T=200 (queues S1E3,
    // not available since it has no file), finished Movie 2 at T=250 (excluded), finished Mini Series at T=300 (excluded).
    await setProgress({
      userId: alice.id,
      movieId: movies[0]!.id,
      positionMs: 90_000n,
      durationMs: 600_000n,
      finished: false,
      watchCount: 0,
      updatedAt: t(100),
    })
    await setProgress({
      userId: alice.id,
      movieId: movies[1]!.id,
      positionMs: 0n,
      durationMs: 600_000n,
      finished: true,
      watchCount: 1,
      updatedAt: t(250),
    })
    await setProgress({
      userId: alice.id,
      episodeId: s1e1.id,
      positionMs: 0n,
      durationMs: 2_400_000n,
      finished: true,
      watchCount: 1,
      updatedAt: t(50),
    })
    await setProgress({
      userId: alice.id,
      episodeId: s1e2.id,
      positionMs: 0n,
      durationMs: 2_400_000n,
      finished: true,
      watchCount: 1,
      updatedAt: t(200),
    })
    await setProgress({
      userId: alice.id,
      episodeId: onlyEp.id,
      positionMs: 0n,
      durationMs: 2_400_000n,
      finished: true,
      watchCount: 1,
      updatedAt: t(300),
    })

    // Bob: in-progress on S1E1 of Andor and Movie 3.
    await setProgress({
      userId: bob.id,
      episodeId: s1e1.id,
      positionMs: 45_000n,
      durationMs: 2_400_000n,
      finished: false,
      watchCount: 0,
      updatedAt: t(400),
    })
    await setProgress({
      userId: bob.id,
      movieId: movies[2]!.id,
      positionMs: 12_000n,
      durationMs: 600_000n,
      finished: false,
      watchCount: 0,
      updatedAt: t(350),
    })

    const aliceHome = await cinemaClient(alice.headers).getHome({})
    // Recently added: Andor (t60), Movie 5 (t50), Movie 4 (t40), Movie 3 (t30), Movie 2 (t20), Movie 1 (t10), Mini Series (t1).
    expect(aliceHome.shelves.map((shelf) => [shelf.kind, shelf.title])).toEqual(
      [
        [ShelfKind.CONTINUE_WATCHING, 'Continue Watching'],
        [ShelfKind.RECENTLY_ADDED, 'Recently Added'],
      ],
    )
    expect(
      recentlyAddedOf(aliceHome).map((entry) => entry.value.title),
    ).toEqual([
      'Andor',
      'Movie 5',
      'Movie 4',
      'Movie 3',
      'Movie 2',
      'Movie 1',
      'Mini Series',
    ])
    expect(aliceHome.heroes).toHaveLength(5)
    expect(
      aliceHome.heroes.map((c) =>
        c.item.case === 'movie' ? c.item.value.title : c.item.value?.title,
      ),
    ).toEqual(['Andor', 'Movie 5', 'Movie 4', 'Movie 3', 'Movie 2'])

    // Alice's Continue Watching: S1E3 queued from finished S1E2 (t200) without skipping its
    // missing file, then Movie 1 (t100).
    const aliceCw = continueWatchingOf(aliceHome)
    expect(aliceCw).toHaveLength(2)
    const firstCw = aliceCw[0]!
    expect(firstCw.item.case).toBe('episode')
    if (firstCw.item.case === 'episode') {
      expect(firstCw.item.value.seriesId).toBe(show.id)
      expect(firstCw.item.value.seriesTitle).toBe('Andor')
      expect(firstCw.item.value.episode?.id).toBe(s1e3Missing.id)
      expect(firstCw.item.value.episode?.id).not.toBe(s2e1.id)
      expect(firstCw.item.value.episode?.progress).toBeUndefined()
      expect(firstCw.item.value.episode?.addedAt).toBeUndefined()
      expect(firstCw.item.value.episode?.available).toBe(false)
    }
    expect(firstCw.progress).toBeUndefined()

    const secondCw = aliceCw[1]!
    expect(secondCw.item.case).toBe('movie')
    if (secondCw.item.case === 'movie') {
      expect(secondCw.item.value.id).toBe(movies[0]!.id)
      expect(secondCw.item.value.available).toBe(true)
    }
    expect(secondCw.progress?.positionMs).toBe(90_000n)

    // Series counts for Alice: Andor has 3 playable episodes, 2 watched.
    const aliceAndor = recentlyAddedOf(aliceHome).flatMap((entry) =>
      entry.kind === 'series' && entry.value.id === show.id
        ? [entry.value]
        : [],
    )[0]
    expect(aliceAndor?.totalEpisodeCount).toBe(3)
    expect(aliceAndor?.watchedEpisodeCount).toBe(2)

    // Bob's Continue Watching only has Bob's own progress: S1E1 (t400), then Movie 3 (t350).
    const bobHome = await cinemaClient(bob.headers).getHome({})
    const bobCw = continueWatchingOf(bobHome)
    expect(bobCw).toHaveLength(2)
    expect(bobCw[0]?.item.case).toBe('episode')
    if (bobCw[0]?.item.case === 'episode') {
      expect(bobCw[0].item.value.episode?.id).toBe(s1e1.id)
    }
    expect(bobCw[0]?.progress?.positionMs).toBe(45_000n)

    expect(bobCw[1]?.item.case).toBe('movie')
    if (bobCw[1]?.item.case === 'movie') {
      expect(bobCw[1].item.value.id).toBe(movies[2]!.id)
    }
    expect(bobCw[1]?.progress?.positionMs).toBe(12_000n)

    // Bob has watched 0 episodes of Andor.
    const bobAndor = recentlyAddedOf(bobHome).flatMap((entry) =>
      entry.kind === 'series' && entry.value.id === show.id
        ? [entry.value]
        : [],
    )[0]
    expect(bobAndor?.totalEpisodeCount).toBe(3)
    expect(bobAndor?.watchedEpisodeCount).toBe(0)
  })
})

describe('GetHome My List shelf', () => {
  it("lists the caller's playable saved titles newest saved first, after Continue Watching", async () => {
    const older = await insertMovie({ title: 'Older' })
    await attachFile({ movieId: older.id })
    const newer = await insertMovie({ title: 'Newer' })
    await attachFile({ movieId: newer.id })
    const noFile = await insertMovie({ title: 'No File' })
    const show = await insertSeries({ title: 'Show' })
    const episode = await insertEpisode(show.id)
    await attachFile({ episodeId: episode.id })
    const emptyShow = await insertSeries({ title: 'Empty Show' })
    await insertEpisode(emptyShow.id)
    const bobs = await insertMovie({ title: 'Bobs' })
    await attachFile({ movieId: bobs.id })

    await saveToMyList(alice.id, { movieId: older.id }, minute(1))
    await saveToMyList(alice.id, { seriesId: show.id }, minute(2))
    await saveToMyList(alice.id, { movieId: newer.id }, minute(3))
    await saveToMyList(alice.id, { movieId: noFile.id }, minute(4))
    await saveToMyList(alice.id, { seriesId: emptyShow.id }, minute(5))
    await saveToMyList(bob.id, { movieId: bobs.id }, minute(6))
    await setProgress({
      userId: alice.id,
      movieId: older.id,
      positionMs: 60_000n,
      durationMs: 600_000n,
      finished: false,
      watchCount: 0,
      updatedAt: minute(10),
    })

    const aliceHome = await cinemaClient(alice.headers).getHome({})
    expect(aliceHome.shelves.map((shelf) => [shelf.kind, shelf.title])).toEqual(
      [
        [ShelfKind.CONTINUE_WATCHING, 'Continue Watching'],
        [ShelfKind.MY_LIST, 'My List'],
        [ShelfKind.RECENTLY_ADDED, 'Recently Added'],
      ],
    )
    expect(itemTitles(shelfItems(aliceHome, ShelfKind.MY_LIST))).toEqual([
      'Newer',
      'Show',
      'Older',
    ])

    const bobHome = await cinemaClient(bob.headers).getHome({})
    expect(itemTitles(shelfItems(bobHome, ShelfKind.MY_LIST))).toEqual(['Bobs'])
  })
})

describe('GetHome genre shelves', () => {
  it('shows the 5 biggest genres in order, newest added first, capped at 20', async () => {
    const drama = await insertGenre('Drama')
    const action = await insertGenre('Action')
    const comedy = await insertGenre('Comedy')
    const horror = await insertGenre('Horror')
    const scifi = await insertGenre('Sci-Fi')
    const western = await insertGenre('Western')
    const musical = await insertGenre('Musical')

    await insertGenreMovies(drama, 21, 100)
    // A series counts and sorts by its newest episode file.
    const show = await insertSeries({ title: 'Drama Show' })
    const episode = await insertEpisode(show.id)
    await attachFile({ episodeId: episode.id, addedAt: minute(500) })
    await tagGenre(drama, { seriesId: show.id })

    const actionIds = await insertGenreMovies(action, 6, 200)
    await insertGenreMovies(comedy, 6, 300)
    // Horror shares one Action movie, so that movie shows on both shelves.
    await insertGenreMovies(horror, 4, 400)
    await tagGenre(horror, { movieId: actionIds[0]! })
    await insertGenreMovies(scifi, 5, 600)
    await insertGenreMovies(western, 5, 700)
    // Musical has 4 playable titles and one without a file, so it is below the minimum.
    await insertGenreMovies(musical, 4, 800)
    const unplayable = await insertMovie({ title: 'Unplayable' })
    await tagGenre(musical, { movieId: unplayable.id })

    const home = await cinemaClient(alice.headers).getHome({})
    const genreShelves = home.shelves.filter(
      (shelf) => shelf.kind === ShelfKind.GENRE,
    )
    // Ties by name: Action before Comedy, then Horror, Sci-Fi and Western, cut at 5.
    expect(genreShelves.map((shelf) => [shelf.title, shelf.genreId])).toEqual([
      ['Drama', drama],
      ['Action', action],
      ['Comedy', comedy],
      ['Horror', horror],
      ['Sci-Fi', scifi],
    ])
    expect(home.shelves.at(-5)?.title).toBe('Drama')

    // With no options every genre with a playable title is counted, as the genre list needs.
    expect(
      (await getGenreTitleCounts(ctx.db)).map((genre) => [
        genre.name,
        genre.titleCount,
      ]),
    ).toEqual([
      ['Drama', 22],
      ['Action', 6],
      ['Comedy', 6],
      ['Horror', 5],
      ['Sci-Fi', 5],
      ['Western', 5],
      ['Musical', 4],
    ])

    const dramaTitles = itemTitles(genreShelves[0]!.items)
    expect(dramaTitles).toHaveLength(20)
    expect(dramaTitles.slice(0, 3)).toEqual([
      'Drama Show',
      'Movie 120',
      'Movie 119',
    ])
    expect(itemTitles(genreShelves[3]!.items)).toEqual([
      'Movie 403',
      'Movie 402',
      'Movie 401',
      'Movie 400',
      'Movie 200',
    ])
    expect(
      home.shelves.filter((shelf) => shelf.kind !== ShelfKind.GENRE),
    ).toHaveLength(1)
    expect(
      home.shelves.every(
        (shelf) => shelf.genreId === '' || shelf.kind === ShelfKind.GENRE,
      ),
    ).toBe(true)
  })

  it('gives no genre shelves for a library with no genres stored, or an empty library', async () => {
    const emptyHome = await cinemaClient(alice.headers).getHome({})
    expect(emptyHome.shelves).toEqual([])
    expect(emptyHome.heroes).toEqual([])

    const movie = await insertMovie({ title: 'Untagged' })
    await attachFile({ movieId: movie.id })
    const home = await cinemaClient(alice.headers).getHome({})
    expect(home.shelves.map((shelf) => shelf.kind)).toEqual([
      ShelfKind.RECENTLY_ADDED,
    ])
  })

  it('makes the same number of queries with 1 genre as with 8', async () => {
    let queries = 0
    const countingDb = drizzle(database.pool, {
      logger: { logQuery: () => (queries += 1) },
    })
    const countingApp = createApp(
      createTestContext({ db: countingDb }),
      await loadModules(),
    )
    const client = cinemaClient(alice.headers, countingApp)
    const countHomeQueries = async () => {
      queries = 0
      await client.getHome({})
      return queries
    }

    await insertGenreMovies(await insertGenre('Genre 0'), 5, 0)
    const oneGenre = await countHomeQueries()
    expect(
      (await client.getHome({})).shelves.filter(
        (shelf) => shelf.kind === ShelfKind.GENRE,
      ),
    ).toHaveLength(1)

    for (let i = 1; i < 8; i += 1) {
      await insertGenreMovies(await insertGenre(`Genre ${i}`), 5, i * 10)
    }
    const eightGenres = await countHomeQueries()
    expect(
      (await client.getHome({})).shelves.filter(
        (shelf) => shelf.kind === ShelfKind.GENRE,
      ),
    ).toHaveLength(5)
    expect(eightGenres).toBe(oneGenre)
  })
})
