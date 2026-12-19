import { cinemaMovies, cinemaSeries } from '#/db/schemas/cinema.js'
import {
  TmdbError,
  type TmdbClient,
  type TmdbTitleDetails,
} from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { fetchDueCinemaDetails } from '#/workers/cinema-details/index.js'
import { titleDetails } from '#test/support/cinema-details.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ZodError } from 'zod'

const START = Date.UTC(2026, 11, 1)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

// The shared failure backoff varies each wait by up to 20 percent either way.
function expectBackoff(next: Date | null, from: number, waitMs: number) {
  const wait = next!.getTime() - from
  expect(wait).toBeGreaterThanOrEqual(waitMs * 0.8)
  expect(wait).toBeLessThanOrEqual(waitMs * 1.2)
}

interface Lookup {
  kind: 'movie' | 'series'
  tmdbId: number
  originalLanguage: string | null | undefined
}

// A TMDB client that answers details lookups from a handler and records each call.
function fakeTmdb(
  handler: (lookup: Lookup) => TmdbTitleDetails | null = (l) =>
    titleDetails({ tmdbId: l.tmdbId }),
): TmdbClient & { lookups: Lookup[] } {
  const lookups: Lookup[] = []
  const answer = async (lookup: Lookup) => {
    lookups.push(lookup)
    return handler(lookup)
  }
  const unused = () => {
    throw new Error('not used')
  }
  return {
    lookups,
    getMovieTitleDetails: (tmdbId, options) =>
      answer({
        kind: 'movie',
        tmdbId,
        originalLanguage: options?.originalLanguage,
      }),
    getSeriesTitleDetails: (tmdbId, options) =>
      answer({
        kind: 'series',
        tmdbId,
        originalLanguage: options?.originalLanguage,
      }),
    search: unused,
    getMovie: unused,
    getSeries: unused,
    getSeason: unused,
    getMovieImdbId: unused,
    getSeriesImdbId: unused,
    getMovieOriginalLanguage: unused,
    getSeriesOriginalLanguage: unused,
  }
}

describe('cinema-details worker', () => {
  let database: TestDatabase
  let clock: number

  beforeAll(async () => {
    database = await createTestDatabase()
    await pushAllSchemas(database)
  })

  afterAll(async () => {
    await database.drop()
  })

  beforeEach(async () => {
    await database.db.delete(cinemaMovies)
    await database.db.delete(cinemaSeries)
    clock = START
  })

  function contextWith(
    tmdb: TmdbClient,
    apiKey = 'test-tmdb-key',
  ): ModuleContext {
    return createTestContext(database, {
      tmdb,
      env: apiKey ? { TMDB_API_KEY: apiKey } : {},
    })
  }

  function run(ctx: ModuleContext) {
    return fetchDueCinemaDetails(ctx, { now: () => clock })
  }

  // Titles created one minute apart, oldest first, with no details yet.
  async function addMovies(count: number, firstTmdbId = 1000) {
    for (let i = 0; i < count; i++) {
      await database.db.insert(cinemaMovies).values({
        tmdbId: firstTmdbId + i,
        title: `Movie ${i}`,
        originalLanguage: 'ja',
        createdAt: new Date(START - (count - i) * MINUTE),
      })
    }
  }

  async function addSeries(count: number, firstTmdbId = 5000) {
    for (let i = 0; i < count; i++) {
      await database.db.insert(cinemaSeries).values({
        tmdbId: firstTmdbId + i,
        title: `Series ${i}`,
        createdAt: new Date(START - (count - i) * MINUTE),
      })
    }
  }

  async function movieByTmdbId(tmdbId: number) {
    const [row] = await database.db
      .select()
      .from(cinemaMovies)
      .where(eq(cinemaMovies.tmdbId, tmdbId))
    return row!
  }

  async function unfetchedCount() {
    const movies = await database.db.select().from(cinemaMovies)
    const series = await database.db.select().from(cinemaSeries)
    return [...movies, ...series].filter((r) => r.detailsNextFetchAt === null)
      .length
  }

  it('backfills a library with no details over repeated runs, never past the cap', async () => {
    // Titles have no media files here, the same as evicted ones, and are still covered.
    await addMovies(25)
    await addSeries(10)
    const tmdb = fakeTmdb()
    const ctx = contextWith(tmdb)

    expect(await run(ctx)).toMatchObject({ fetched: 20, failed: 0 })
    expect(tmdb.lookups).toHaveLength(20)
    expect(await run(ctx)).toMatchObject({ fetched: 15, failed: 0 })
    expect(tmdb.lookups).toHaveLength(35)
    expect(await run(ctx)).toMatchObject({ fetched: 0, failed: 0 })
    expect(tmdb.lookups).toHaveLength(35)
    expect(await unfetchedCount()).toBe(0)

    const movie = await movieByTmdbId(1000)
    expect(movie.ageRating).toBe('R')
    expect(movie.tmdbScore).toBe(8.2)
    expect(movie.detailsFailures).toBe(0)
    expect(tmdb.lookups).toContainEqual({
      kind: 'movie',
      tmdbId: 1000,
      originalLanguage: 'ja',
    })
    expect(tmdb.lookups.filter((l) => l.kind === 'series')).toHaveLength(10)
  })

  it('fetches a title added during the backfill on the next run', async () => {
    await addMovies(50)
    const tmdb = fakeTmdb()
    const ctx = contextWith(tmdb)
    await run(ctx)

    // Both the matcher and the download flow create a row with no details, like this one.
    await database.db.insert(cinemaSeries).values({
      tmdbId: 9999,
      title: 'Just added',
      createdAt: new Date(START + MINUTE),
    })
    tmdb.lookups.length = 0
    await run(ctx)
    expect(tmdb.lookups[0]).toMatchObject({ kind: 'series', tmdbId: 9999 })
    expect(tmdb.lookups).toHaveLength(20)
  })

  it('stops on a TMDB rate limit without marking anything failed', async () => {
    await addMovies(5)
    let calls = 0
    const tmdb = fakeTmdb((l) => {
      calls += 1
      if (calls === 3) {
        throw new TmdbError('rate_limited', 'too many requests', {
          status: 429,
        })
      }
      return titleDetails({ tmdbId: l.tmdbId })
    })
    const ctx = contextWith(tmdb)

    expect(await run(ctx)).toEqual({
      fetched: 2,
      failed: 0,
      stoppedByTmdb: true,
      notConfigured: false,
    })
    const limited = await movieByTmdbId(tmdb.lookups[2]!.tmdbId)
    expect(limited.detailsFailures).toBe(0)
    expect(limited.detailsNextFetchAt).toBeNull()
    expect(await unfetchedCount()).toBe(3)

    expect(await run(ctx)).toMatchObject({ fetched: 3, stoppedByTmdb: false })
    expect(await unfetchedCount()).toBe(0)
  })

  it.each([503, 401, 403])(
    'stops on a TMDB outage or rejected key (%i) the same way',
    async (status) => {
      await addMovies(2)
      const tmdb = fakeTmdb(() => {
        throw new TmdbError('unavailable', 'TMDB request failed', { status })
      })
      expect(await run(contextWith(tmdb))).toMatchObject({
        fetched: 0,
        failed: 0,
        stoppedByTmdb: true,
      })
      expect(tmdb.lookups).toHaveLength(1)
      expect(await unfetchedCount()).toBe(2)
    },
  )

  it('backs off a title TMDB answers badly about, without stopping the run', async () => {
    await addMovies(3)
    const tmdb = fakeTmdb((l) => {
      if (l.tmdbId === 1002) {
        throw new TmdbError('unavailable', 'unexpected payload', {
          cause: new ZodError([]),
        })
      }
      if (l.tmdbId === 1001) {
        throw new TmdbError('unavailable', 'bad request', { status: 422 })
      }
      return titleDetails({ tmdbId: l.tmdbId })
    })
    expect(await run(contextWith(tmdb))).toMatchObject({
      fetched: 1,
      failed: 2,
      stoppedByTmdb: false,
    })
    expect((await movieByTmdbId(1001)).detailsFailures).toBe(1)
    expect((await movieByTmdbId(1002)).detailsFailures).toBe(1)
  })

  it('backs off a failing title without blocking the others', async () => {
    await addMovies(3)
    let failing = true
    const tmdb = fakeTmdb((l) => {
      if (l.tmdbId === 1001 && failing) {
        throw new Error('bad payload')
      }
      return titleDetails({ tmdbId: l.tmdbId })
    })
    const ctx = contextWith(tmdb)

    expect(await run(ctx)).toMatchObject({ fetched: 2, failed: 1 })
    const failed = await movieByTmdbId(1001)
    expect(failed.detailsFailures).toBe(1)
    expectBackoff(failed.detailsNextFetchAt, START, MINUTE)

    // Not due again until its backoff runs out.
    tmdb.lookups.length = 0
    clock = failed.detailsNextFetchAt!.getTime() - 1
    expect(await run(ctx)).toMatchObject({ fetched: 0, failed: 0 })
    expect(tmdb.lookups).toHaveLength(0)

    // Fails again and waits longer.
    clock += 1
    expect(await run(ctx)).toMatchObject({ fetched: 0, failed: 1 })
    const again = await movieByTmdbId(1001)
    expect(again.detailsFailures).toBe(2)
    expectBackoff(again.detailsNextFetchAt, clock, 2 * MINUTE)

    failing = false
    clock = again.detailsNextFetchAt!.getTime()
    expect(await run(ctx)).toMatchObject({ fetched: 1, failed: 0 })
    expect((await movieByTmdbId(1001)).detailsFailures).toBe(0)
  })

  it('keeps what a title has when TMDB no longer knows it, and backs it off', async () => {
    await addMovies(1)
    let known = true
    const tmdb = fakeTmdb((l) =>
      known ? titleDetails({ tmdbId: l.tmdbId }) : null,
    )
    const ctx = contextWith(tmdb)
    await run(ctx)

    known = false
    clock = START + 31 * DAY
    expect(await run(ctx)).toMatchObject({ fetched: 0, failed: 1 })
    const movie = await movieByTmdbId(1000)
    expect(movie.ageRating).toBe('R')
    expect(movie.detailsFailures).toBe(1)
    expectBackoff(movie.detailsNextFetchAt, clock, MINUTE)
  })

  it('refetches a title once its details are 30 days old', async () => {
    await addSeries(1)
    const tmdb = fakeTmdb((l) => titleDetails({ tmdbId: l.tmdbId, score: 7 }))
    const ctx = contextWith(tmdb)
    await run(ctx)

    clock = START + 30 * DAY - 1
    expect(await run(ctx)).toMatchObject({ fetched: 0 })

    clock = START + 30 * DAY
    expect(await run(ctx)).toMatchObject({ fetched: 1 })
    expect(tmdb.lookups).toHaveLength(2)
    const [series] = await database.db.select().from(cinemaSeries)
    expect(series!.detailsNextFetchAt).toEqual(new Date(clock + 30 * DAY))
  })

  it('fetches never-fetched titles before stale ones', async () => {
    await addMovies(1)
    const tmdb = fakeTmdb()
    const ctx = contextWith(tmdb)
    await run(ctx)

    clock = START + 31 * DAY
    await addSeries(1)
    tmdb.lookups.length = 0
    await fetchDueCinemaDetails(ctx, { now: () => clock, batchSize: 1 })
    expect(tmdb.lookups).toEqual([
      expect.objectContaining({ kind: 'series', tmdbId: 5000 }),
    ])
  })

  it('does nothing without a TMDB key', async () => {
    await addMovies(2)
    const tmdb = fakeTmdb()
    expect(await run(contextWith(tmdb, ''))).toEqual({
      fetched: 0,
      failed: 0,
      stoppedByTmdb: false,
      notConfigured: true,
    })
    expect(tmdb.lookups).toHaveLength(0)
    expect(await unfetchedCount()).toBe(2)
  })
})
