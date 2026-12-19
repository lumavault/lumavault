import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CinemaService,
  ShelfKind,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import {
  continueWatchingOf,
  recentlyAddedOf,
} from '#test/support/cinema-home.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext, type TestUser } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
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
})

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
