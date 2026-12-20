import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CatalogKind,
  CinemaService,
  ShelfKind,
  type GetHomeResponse,
  type Shelf,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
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
  cinemaSimilarTitles,
  cinemaTitleGenres,
} from '#/db/schemas/cinema/discovery.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { cinemaTitleAvailability } from '#/db/schemas/cinema/title-availability.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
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
import { drizzle } from 'drizzle-orm/node-postgres'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser

const {
  makeUserInHousehold,
  insertMovie,
  insertSeries,
  insertEpisode,
  attachFile,
  setProgress,
} = cinemaSeed(() => ctx)

function cinemaClient(target: Hono = app): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      fetch: async (input, init) => target.request(new Request(input, init)),
      interceptors: [
        (next) => (req) => {
          alice.headers.forEach((value, key) => req.header.set(key, value))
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
})

beforeEach(async () => {
  await ctx.db.delete(cinemaWatchProgress)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(cinemaGenres)
  await ctx.db.delete(cinemaTitleAvailability)
  await ctx.db.delete(cinemaSources)
})

afterAll(async () => {
  await database.drop()
})

type Title =
  | { kind: 'movie'; id: string; tmdbId: number }
  | { kind: 'series'; id: string; tmdbId: number }

const minute = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes))

// A movie with a playable file, or with none when playable is false.
async function movie(title: string, playable = true): Promise<Title> {
  const row = await insertMovie({ title })
  if (playable) {
    await attachFile({ movieId: row.id, addedAt: minute(0) })
  }
  return { kind: 'movie', id: row.id, tmdbId: row.tmdbId }
}

// A series with this many playable episodes, returned with their IDs.
async function series(title: string, episodes = 1) {
  const row = await insertSeries({ title })
  const episodeIds: string[] = []
  for (let i = 1; i <= episodes; i += 1) {
    const episode = await insertEpisode(row.id, { episodeNumber: i })
    await attachFile({ episodeId: episode.id, addedAt: minute(0) })
    episodeIds.push(episode.id)
  }
  const ref: Title = { kind: 'series', id: row.id, tmdbId: row.tmdbId }
  return { ...ref, episodeIds }
}

let nextOutsideTmdbId = 900_000

// A title outside the library, known only by kind and TMDB ID.
function outside(kind: Title['kind'] = 'movie'): Title {
  nextOutsideTmdbId += 1
  return { kind, id: '', tmdbId: nextOutsideTmdbId }
}

// Stores the last availability answer for each title.
async function markAvailability(
  answer: 'yes' | 'no' | 'unchecked',
  titles: Title[],
) {
  await ctx.db.insert(cinemaTitleAvailability).values(
    titles.map((title) => ({
      kind: title.kind,
      tmdbId: title.tmdbId,
      answer,
    })),
  )
}

async function enableSource() {
  await ctx.db.insert(cinemaSources).values({
    manifestUrl: `https://source.test/${nextOutsideTmdbId}/manifest.json`,
    name: 'Test Source',
  })
}

async function movies(prefix: string, count: number): Promise<Title[]> {
  const titles: Title[] = []
  for (let i = 0; i < count; i += 1) {
    titles.push(await movie(`${prefix} ${i}`))
  }
  return titles
}

// Stores similar in TMDB order for the seed.
async function storeSimilar(seed: Title, similar: Title[]) {
  await ctx.db.insert(cinemaSimilarTitles).values(
    similar.map((title, position) => ({
      movieId: seed.kind === 'movie' ? seed.id : null,
      seriesId: seed.kind === 'series' ? seed.id : null,
      position,
      kind: title.kind,
      tmdbId: title.tmdbId,
      title: 'TMDB title',
    })),
  )
}

// Watch progress on a movie, or on an episode for a series.
async function watch(
  target: { movieId: string } | { episodeId: string },
  options: {
    at: number
    positionMs?: bigint
    finished?: boolean
    watchCount?: number
  },
) {
  await setProgress({
    userId: alice.id,
    ...target,
    positionMs: options.positionMs ?? 0n,
    durationMs: 7_200_000n,
    finished: options.finished ?? false,
    watchCount: options.watchCount ?? 0,
    updatedAt: minute(options.at),
  })
}

function becauseYouWatched(home: GetHomeResponse): Shelf[] {
  return home.shelves.filter(
    (shelf) => shelf.kind === ShelfKind.BECAUSE_YOU_WATCHED,
  )
}

function itemIds(shelf: Shelf): string[] {
  return shelf.items.map((entry) =>
    entry.item.case === 'movie' || entry.item.case === 'series'
      ? entry.item.value.id
      : '',
  )
}

// Library items by ID and outside items by kind and TMDB ID, in shelf order.
function itemKeys(shelf: Shelf): string[] {
  return shelf.items.map((entry) => {
    switch (entry.item.case) {
      case 'movie':
      case 'series':
        return entry.item.value.id
      case 'outsideTitle':
        return outsideKey(entry.item.value)
      default:
        return ''
    }
  })
}

function outsideKey(title: { kind: number; tmdbId: number }): string {
  return `outside:${title.kind}:${title.tmdbId}`
}

// The key itemKeys gives a library title, or an outside one when id is empty.
function keyOf(title: Title): string {
  const kind = title.kind === 'movie' ? CatalogKind.MOVIE : CatalogKind.SERIES
  return title.id ? title.id : outsideKey({ kind, tmdbId: title.tmdbId })
}

const tenMinutesMs = 600_000n

describe('GetHome Because you watched shelves', () => {
  it('builds a shelf from a finished movie and from one episode played to 10 minutes', async () => {
    // The movie seed was evicted: it has no file and still counts.
    const arrival = await movie('Arrival', false)
    const andor = await series('Andor', 2)
    const movieMatches = await movies('Like Arrival', 5)
    const seriesMatches = await movies('Like Andor', 5)
    await storeSimilar(arrival, movieMatches)
    await storeSimilar(andor, seriesMatches)
    // Finished once and rewatching now: watch count above zero, finished false.
    await watch({ movieId: arrival.id }, { at: 10, watchCount: 1 })
    await watch(
      { episodeId: andor.episodeIds[0]! },
      { at: 20, positionMs: tenMinutesMs },
    )
    const genre = await ctx.db
      .insert(cinemaGenres)
      .values({ tmdbId: 1, name: 'Drama' })
      .returning()
    for (const title of movieMatches) {
      await ctx.db
        .insert(cinemaTitleGenres)
        .values({ genreId: genre[0]!.id, movieId: title.id })
    }

    const home = await cinemaClient().getHome({})
    expect(home.shelves.map((shelf) => shelf.title)).toEqual([
      'Continue Watching',
      'Recently Added',
      'Because you watched Andor',
      'Because you watched Arrival',
      'Drama',
    ])
    const [andorShelf, arrivalShelf] = becauseYouWatched(home)
    expect(andorShelf!.watchedTitle?.target).toEqual({
      case: 'seriesId',
      value: andor.id,
    })
    expect(itemIds(andorShelf!)).toEqual(seriesMatches.map((t) => t.id))
    expect(arrivalShelf!.watchedTitle?.target).toEqual({
      case: 'movieId',
      value: arrival.id,
    })
    expect(itemIds(arrivalShelf!)).toEqual(movieMatches.map((t) => t.id))
  })

  it('gives no shelf below the watched rule, with too few matches, or with no similar titles', async () => {
    const short = await movie('Short Watch')
    const fewMatches = await movie('Few Matches')
    const noSimilar = await movie('No Similar')
    await storeSimilar(short, await movies('Like Short', 5))
    await storeSimilar(fewMatches, await movies('Like Few', 4))
    await watch(
      { movieId: short.id },
      { at: 30, positionMs: tenMinutesMs - 1n },
    )
    await watch({ movieId: fewMatches.id }, { at: 20, finished: true })
    await watch({ movieId: noSimilar.id }, { at: 10, finished: true })

    const home = await cinemaClient().getHome({})
    expect(becauseYouWatched(home)).toEqual([])
  })

  it('leaves out the seed, finished titles and repeats, keeping TMDB order and in-progress titles', async () => {
    const seed = await movie('Seed')
    const [a, b, c, d, e] = await movies('Match', 5)
    const finishedMovie = await movie('Finished Movie')
    const inProgress = await movie('In Progress')
    const unplayable = await movie('Unplayable', false)
    // Every playable episode finished once, though one is being rewatched: left out.
    const doneShow = await series('Done Show', 2)
    // One of two playable episodes finished: kept.
    const halfShow = await series('Half Show', 2)
    await storeSimilar(seed, [
      seed,
      a!,
      finishedMovie,
      b!,
      doneShow,
      unplayable,
      c!,
      halfShow,
      a!,
      inProgress,
      d!,
      e!,
    ])
    await watch({ movieId: seed.id }, { at: 50, finished: true, watchCount: 1 })
    await watch({ movieId: finishedMovie.id }, { at: 1, watchCount: 2 })
    await watch({ movieId: inProgress.id }, { at: 2, positionMs: 60_000n })
    await watch(
      { episodeId: doneShow.episodeIds[0]! },
      { at: 3, finished: true, watchCount: 1 },
    )
    await watch(
      { episodeId: doneShow.episodeIds[1]! },
      { at: 4, positionMs: 1_000n, watchCount: 1 },
    )
    await watch(
      { episodeId: halfShow.episodeIds[0]! },
      { at: 5, finished: true, watchCount: 1 },
    )

    const shelves = becauseYouWatched(await cinemaClient().getHome({}))
    // The other watched titles are seeds too, but have no similar titles stored.
    expect(shelves.map((shelf) => shelf.title)).toEqual([
      'Because you watched Seed',
    ])
    expect(itemIds(shelves[0]!)).toEqual(
      [a, b, c, halfShow, inProgress, d, e].map((t) => t!.id),
    )
  })

  it('skips a later seed whose shelf opens with more than 2 of the first shelf’s opening titles', async () => {
    const first = await movie('First')
    const copy = await movie('Copy')
    const third = await movie('Third')
    const fourth = await movie('Fourth')
    const shared = await movies('Shared', 5)
    const fresh = await movies('Fresh', 5)
    await storeSimilar(first, shared)
    // 3 of its first 5 are in the first shelf's first 5: skipped.
    await storeSimilar(copy, [...shared.slice(0, 3), ...fresh.slice(0, 2)])
    // 2 of its first 5 shared: shown, and later repeats are fine.
    await storeSimilar(third, [
      shared[0]!,
      ...fresh.slice(0, 3),
      shared[1]!,
      shared[2]!,
    ])
    await storeSimilar(fourth, fresh)
    await watch({ movieId: first.id }, { at: 40, finished: true })
    await watch({ movieId: copy.id }, { at: 30, finished: true })
    await watch({ movieId: third.id }, { at: 20, finished: true })
    await watch({ movieId: fourth.id }, { at: 10, finished: true })

    const shelves = becauseYouWatched(await cinemaClient().getHome({}))
    expect(shelves.map((shelf) => shelf.title)).toEqual([
      'Because you watched First',
      'Because you watched Third',
    ])
  })

  it('makes the same number of queries with 1 seed as with 10', async () => {
    let queries = 0
    const countingDb = drizzle(database.pool, {
      logger: { logQuery: () => (queries += 1) },
    })
    const client = cinemaClient(
      createApp(createTestContext({ db: countingDb }), await loadModules()),
    )
    const countHomeQueries = async () => {
      queries = 0
      const home = await client.getHome({})
      return { queries, shelves: becauseYouWatched(home).length }
    }
    await enableSource()
    const addSeed = async (i: number) => {
      const seed = await movie(`Seed ${i}`)
      const outsideTitles = [outside('movie'), outside('series')]
      await markAvailability('yes', outsideTitles)
      await storeSimilar(seed, [
        ...(await movies(`Like ${i}`, 3)),
        ...outsideTitles,
      ])
      await watch({ movieId: seed.id }, { at: i, finished: true })
    }

    await addSeed(0)
    const oneSeed = await countHomeQueries()
    expect(oneSeed.shelves).toBe(1)
    for (let i = 1; i < 10; i += 1) {
      await addSeed(i)
    }
    const tenSeeds = await countHomeQueries()
    expect(tenSeeds.shelves).toBe(2)
    expect(tenSeeds.queries).toBe(oneSeed.queries)
  })

  it('mixes the hero from Recently Added, My List, Because you watched and the top genre', async () => {
    const newest = await insertMovie({ title: 'Newest' })
    await attachFile({ movieId: newest.id, addedAt: minute(100) })
    const saved = await movie('Saved')
    await ctx.db.insert(cinemaMyList).values({
      userId: alice.id,
      kind: 'movie',
      tmdbId: saved.tmdbId,
      addedAt: minute(1),
    })
    const seed = await movie('Seed', false)
    const similar = await movies('Like', 5)
    await storeSimilar(seed, similar)
    await watch({ movieId: seed.id }, { at: 1, finished: true })
    const [genre] = await ctx.db
      .insert(cinemaGenres)
      .values({ tmdbId: 1, name: 'Drama' })
      .returning()
    for (const title of await movies('Genre', 5)) {
      await ctx.db
        .insert(cinemaTitleGenres)
        .values({ genreId: genre!.id, movieId: title.id })
    }

    const home = await cinemaClient().getHome({})
    const firstOf = (kind: ShelfKind) =>
      itemIds(home.shelves.find((shelf) => shelf.kind === kind)!)[0]
    const heroIds = home.heroes.map((hero) => hero.item.value!.id)
    const picked = [
      newest.id,
      saved.id,
      similar[0]!.id,
      firstOf(ShelfKind.GENRE),
    ]
    const recentlyAdded = itemIds(
      home.shelves.find((shelf) => shelf.kind === ShelfKind.RECENTLY_ADDED)!,
    )
    expect(heroIds).toEqual([
      ...picked,
      recentlyAdded.find((id) => !picked.includes(id)),
    ])
    expect(new Set(heroIds).size).toBe(5)
  })
})

describe('GetHome Because you watched outside titles', () => {
  it('mixes library and available outside titles in TMDB order', async () => {
    await enableSource()
    const seed = await movie('Seed')
    const [a, b] = await movies('Library', 2)
    const libraryShow = await series('Library Show')
    const outsideMovie = outside('movie')
    const outsideShow = outside('series')
    const outsideMovie2 = outside('movie')
    const unchecked = outside('movie')
    const unavailable = outside('series')
    const unknown = outside('movie')
    await markAvailability('yes', [outsideMovie, outsideShow, outsideMovie2])
    await markAvailability('unchecked', [unchecked])
    await markAvailability('no', [unavailable])
    const order = [
      outsideMovie,
      a!,
      unchecked,
      outsideShow,
      libraryShow,
      unavailable,
      unknown,
      b!,
      outsideMovie2,
    ]
    await storeSimilar(seed, order)
    await watch({ movieId: seed.id }, { at: 1, finished: true })

    const [shelf] = becauseYouWatched(await cinemaClient().getHome({}))
    expect(itemKeys(shelf!)).toEqual(
      [outsideMovie, a!, outsideShow, libraryShow, b!, outsideMovie2].map((t) =>
        keyOf(t),
      ),
    )
    const first = shelf!.items[0]!.item
    expect(first.case === 'outsideTitle' && first.value).toMatchObject({
      title: 'TMDB title',
      inLibrary: false,
      libraryId: '',
    })
  })

  it('shows evicted titles as outside unless the viewer finished them, once each', async () => {
    await enableSource()
    const seed = await movie('Seed')
    const library = await movies('Library', 2)
    const evicted = await movie('Evicted', false)
    const finishedEvicted = await movie('Finished Evicted', false)
    // A series whose files were evicted, with every stored episode finished once.
    const doneShowRow = await insertSeries({ title: 'Done Show' })
    const doneEpisode = await insertEpisode(doneShowRow.id, {
      episodeNumber: 1,
    })
    const doneShow: Title = {
      kind: 'series',
      id: doneShowRow.id,
      tmdbId: doneShowRow.tmdbId,
    }
    // One of two stored episodes finished: still shown.
    const halfShowRow = await insertSeries({ title: 'Half Show' })
    const halfEpisode = await insertEpisode(halfShowRow.id, {
      episodeNumber: 1,
    })
    await insertEpisode(halfShowRow.id, { episodeNumber: 2 })
    const halfShow: Title = {
      kind: 'series',
      id: halfShowRow.id,
      tmdbId: halfShowRow.tmdbId,
    }
    const outsideMovie = outside('movie')
    await markAvailability('yes', [
      evicted,
      finishedEvicted,
      doneShow,
      halfShow,
      outsideMovie,
    ])
    await storeSimilar(seed, [
      evicted,
      ...library,
      finishedEvicted,
      doneShow,
      halfShow,
      evicted,
      outsideMovie,
    ])
    await watch({ movieId: seed.id }, { at: 10, finished: true })
    await watch({ movieId: finishedEvicted.id }, { at: 1, watchCount: 1 })
    await watch({ episodeId: doneEpisode.id }, { at: 2, watchCount: 1 })
    await watch({ episodeId: halfEpisode.id }, { at: 3, watchCount: 1 })

    const [shelf] = becauseYouWatched(await cinemaClient().getHome({}))
    const expected = [evicted, ...library, halfShow, outsideMovie]
    expect(itemKeys(shelf!)).toEqual(
      expected.map((t) =>
        t === evicted || t === halfShow || t === outsideMovie
          ? keyOf({ ...t, id: '' })
          : keyOf(t),
      ),
    )
  })

  it('counts outside titles toward the minimum and the opening overlap', async () => {
    await enableSource()
    const first = await movie('First')
    const copy = await movie('Copy')
    const short = await movie('Short')
    const shared = [outside(), outside(), outside()]
    const fresh = await movies('Fresh', 2)
    await markAvailability('yes', shared)
    await storeSimilar(first, [...shared, ...fresh])
    // 3 of its first 5 are in the first shelf's first 5: skipped.
    await storeSimilar(copy, [...shared, ...(await movies('Other', 2))])
    // 4 titles with one outside: too few.
    const shortOutside = outside()
    await markAvailability('yes', [shortOutside])
    await storeSimilar(short, [shortOutside, ...(await movies('Short', 3))])
    await watch({ movieId: first.id }, { at: 30, finished: true })
    await watch({ movieId: copy.id }, { at: 20, finished: true })
    await watch({ movieId: short.id }, { at: 10, finished: true })

    const shelves = becauseYouWatched(await cinemaClient().getHome({}))
    expect(shelves.map((shelf) => shelf.title)).toEqual([
      'Because you watched First',
    ])
    expect(shelves[0]!.items).toHaveLength(5)
  })

  it('shows library titles only with no source enabled', async () => {
    await ctx.db.insert(cinemaSources).values({
      manifestUrl: 'https://source.test/disabled/manifest.json',
      name: 'Disabled Source',
      enabled: false,
    })
    const seed = await movie('Seed')
    const library = await movies('Library', 5)
    const outsideMovie = outside()
    await markAvailability('yes', [outsideMovie])
    await storeSimilar(seed, [outsideMovie, ...library])
    await watch({ movieId: seed.id }, { at: 1, finished: true })

    const [shelf] = becauseYouWatched(await cinemaClient().getHome({}))
    expect(itemKeys(shelf!)).toEqual(library.map((t) => t.id))
  })
})
