import { getMyRequests } from '#/data/cinema/request/get-request.js'
import {
  cinemaEpisodes,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import type { ModuleContext } from '#/server/modules.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext, signUp } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext
const seed = cinemaSeed(() => ctx)

beforeAll(async () => {
  database = await createTestDatabase()
  ctx = createTestContext(database)
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await ctx.db.delete(cinemaRequests)
  await ctx.db.delete(cinemaDownloadJobs)
  await ctx.db.delete(cinemaWatchProgress)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
})

// Puts an auto-queued request for the viewer on a ready job for the movie.
async function requestMovie(userId: string, tmdbMovieId: number) {
  const [job] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId,
      displayTitle: 'Arrival',
      priority: 'low',
      status: 'ready',
    })
    .returning()
  await ctx.db.insert(cinemaRequests).values({
    userId,
    jobId: job!.id,
    priority: 'low',
    autoQueued: true,
  })
}

describe('getMyRequests', () => {
  it('marks a movie finished only once this viewer has watched it', async () => {
    const [alice, bob] = await Promise.all([
      signUp(ctx, `alice-${Date.now()}@example.com`),
      signUp(ctx, `bob-${Date.now()}@example.com`),
    ])
    const movie = await seed.insertMovie()
    await requestMovie(alice.id, movie.tmdbId)
    await requestMovie(bob.id, movie.tmdbId)
    await ctx.db
      .insert(cinemaWatchProgress)
      .values({ userId: bob.id, movieId: movie.id, finished: true })

    const finishedSince = new Date(0)
    const [mine] = await getMyRequests(ctx.db, alice.id, finishedSince)
    const [theirs] = await getMyRequests(ctx.db, bob.id, finishedSince)

    expect(mine).toMatchObject({ libraryId: movie.id, finished: false })
    expect(theirs).toMatchObject({ libraryId: movie.id, finished: true })
  })
})
