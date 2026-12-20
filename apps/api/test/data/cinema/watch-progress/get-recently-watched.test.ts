import { getRecentlyWatchedTitles } from '#/data/cinema/watch-progress/get-recently-watched.js'
import {
  cinemaEpisodes,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import type { ModuleContext } from '#/server/modules.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext, signUp } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const WATCHED_MS = 600_000n
const at = (minute: number) => new Date(Date.UTC(2030, 0, 1, 0, minute))

let database: TestDatabase
let ctx: ModuleContext
const seed = cinemaSeed(() => ctx)

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await ctx.db.delete(cinemaWatchProgress)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
})

describe('getRecentlyWatchedTitles', () => {
  it('lists titles any viewer watched, most recent first, a series once', async () => {
    const [alice, bob] = await Promise.all([
      signUp(ctx, `alice-${Date.now()}@example.com`),
      signUp(ctx, `bob-${Date.now()}@example.com`),
    ])
    const old = await seed.insertMovie()
    const fresh = await seed.insertMovie()
    const barely = await seed.insertMovie()
    const series = await seed.insertSeries()
    const [e1, e2] = await Promise.all([
      seed.insertEpisode(series.id, { episodeNumber: 1 }),
      seed.insertEpisode(series.id, { episodeNumber: 2 }),
    ])
    await ctx.db.insert(cinemaWatchProgress).values([
      { userId: alice.id, movieId: old.id, finished: true, updatedAt: at(1) },
      { userId: bob.id, movieId: fresh.id, watchCount: 1, updatedAt: at(5) },
      {
        userId: alice.id,
        episodeId: e1.id,
        positionMs: WATCHED_MS,
        updatedAt: at(2),
      },
      { userId: bob.id, episodeId: e2.id, finished: true, updatedAt: at(3) },
      // Not far enough in to count.
      {
        userId: bob.id,
        movieId: barely.id,
        positionMs: 1000n,
        updatedAt: at(9),
      },
    ])

    const titles = await getRecentlyWatchedTitles(ctx.db, {
      watchedPositionMs: WATCHED_MS,
      limit: 10,
    })

    expect(titles).toEqual([
      { kind: 'movie', id: fresh.id },
      { kind: 'series', id: series.id },
      { kind: 'movie', id: old.id },
    ])
    expect(
      await getRecentlyWatchedTitles(ctx.db, {
        watchedPositionMs: WATCHED_MS,
        limit: 1,
      }),
    ).toEqual([{ kind: 'movie', id: fresh.id }])
  })
})
