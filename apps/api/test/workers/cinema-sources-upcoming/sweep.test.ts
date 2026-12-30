import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import { releaseTimeForAirDate } from '#/data/cinema/download-job/release.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { getAllUpcomingSeries } from '#/data/cinema/upcoming-series/get-upcoming-series.js'
import { upsertUpcomingSeries } from '#/data/cinema/upcoming-series/upsert-upcoming-series.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { cinemaMyList } from '#/db/schemas/cinema/discovery.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { cinemaUpcomingSeries } from '#/db/schemas/cinema/upcoming.js'
import {
  TmdbError,
  type TmdbEpisodeDetails,
  type TmdbSeriesDetails,
  type TmdbSeriesStatus,
} from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'
import { EPISODE_GONE_REASON } from '#/workers/cinema-sources-jobs/index.js'
import {
  formatUpcomingSummary,
  sweepUpcomingSeries,
  UPCOMING_ENDED_READ_EVERY_MS,
  UPCOMING_READ_EVERY_MS,
} from '#/workers/cinema-sources-upcoming/index.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext, signUp } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { fakeTmdbClient } from '#test/support/tmdb.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const DAY = 24 * 60 * 60 * 1000

// The run's clock, near the database clock so jobs it creates were queued before their release.
const NOW = new Date()

function airDateIn(days: number): string {
  return new Date(NOW.getTime() + days * DAY).toISOString().slice(0, 10)
}

interface FakeSeries {
  status: TmdbSeriesStatus | null
  // Season number to its episodes' air dates, by episode number from 1.
  seasons: Record<number, (string | null)[]>
  // Season premiere dates; omitted ones use their first episode's date.
  premieres?: Record<number, string | null>
  // Listed seasons whose season call answers nothing.
  unanswered?: number[]
}

function episode(number: number, airDate: string | null): TmdbEpisodeDetails {
  return {
    tmdbId: number * 1000 + number,
    episodeNumber: number,
    title: `Episode ${number}`,
    overview: '',
    airDate,
    runtimeMinutes: 45,
    stillPath: null,
  }
}

describe('cinema-sources-upcoming worker', () => {
  let database: TestDatabase
  let ctx: ModuleContext
  const seed = cinemaSeed(() => ctx)
  let userId: string
  // What the fake TMDB knows, by series TMDB ID, and the calls it got.
  let tmdbSeries: Map<number, FakeSeries>
  let calls: string[]
  let failOn: ((call: string) => Error | null) | null

  function seriesDetails(tmdbId: number, fake: FakeSeries): TmdbSeriesDetails {
    return {
      tmdbId,
      title: `Series ${tmdbId}`,
      overview: '',
      firstAirYear: 2020,
      posterPath: `/p${tmdbId}.jpg`,
      backdropPath: null,
      originalLanguage: 'en',
      seasons: Object.entries(fake.seasons).map(([n, dates]) => ({
        seasonNumber: Number(n),
        name: `Season ${n}`,
        episodeCount: dates.length,
        airDate:
          fake.premieres?.[Number(n)] !== undefined
            ? fake.premieres[Number(n)]!
            : (dates[0] ?? null),
      })),
      status: fake.status,
      nextEpisodeToAir: null,
    }
  }

  function track(call: string) {
    calls.push(call)
    const err = failOn?.(call)
    if (err) throw err
  }

  beforeAll(async () => {
    database = await createTestDatabase()
    ctx = createTestContext(database, {
      env: { TMDB_API_KEY: 'test-key' },
      tmdb: fakeTmdbClient({
        async getSeries(tmdbId) {
          track(`series ${tmdbId}`)
          const fake = tmdbSeries.get(tmdbId)
          return fake ? seriesDetails(tmdbId, fake) : null
        },
        async getSeason(tmdbId, seasonNumber) {
          track(`season ${tmdbId} ${seasonNumber}`)
          const fake = tmdbSeries.get(tmdbId)
          const dates = fake?.seasons[seasonNumber]
          if (!dates || fake?.unanswered?.includes(seasonNumber)) return null
          return {
            tmdbSeriesId: tmdbId,
            seasonNumber,
            episodes: dates.map((d, i) => episode(i + 1, d)),
          }
        },
      }),
    })
    userId = (await signUp(ctx, 'viewer@example.com')).id
  })

  afterAll(async () => {
    await database.drop()
  })

  beforeEach(async () => {
    tmdbSeries = new Map()
    calls = []
    failOn = null
    await ctx.db.delete(cinemaUpcomingSeries)
    await ctx.db.delete(cinemaDownloadJobs)
    await ctx.db.delete(cinemaMyList)
    await ctx.db.delete(cinemaSeries)
  })

  async function librarySeries(fake: FakeSeries) {
    const row = await seed.insertSeries()
    tmdbSeries.set(row.tmdbId, fake)
    return row
  }

  async function myListSeries(tmdbId: number, fake: FakeSeries) {
    tmdbSeries.set(tmdbId, fake)
    await ctx.db.insert(cinemaMyList).values({ userId, kind: 'series', tmdbId })
  }

  async function waitingJob(
    tmdbSeriesId: number,
    seasonNumber: number,
    episodeNumber: number,
    airDate: string,
  ): Promise<DownloadJobRow> {
    const row = await createDownloadJobIfNoneActive(ctx.db, {
      target: { kind: 'episode', tmdbSeriesId, seasonNumber, episodeNumber },
      displayTitle: 'Title',
      priority: 'low',
      mode: 'when_ready',
      releaseAt: releaseTimeForAirDate(airDate),
    })
    return row!
  }

  async function readJob(id: string): Promise<DownloadJobRow> {
    const [row] = await ctx.db
      .select()
      .from(cinemaDownloadJobs)
      .where(eq(cinemaDownloadJobs.id, id))
    return row!
  }

  async function stored(tmdbId: number) {
    const rows = await getAllUpcomingSeries(ctx.db)
    return rows.find((r) => r.tmdbId === tmdbId)
  }

  function run(at = NOW) {
    return sweepUpcomingSeries(ctx, { now: () => at })
  }

  it('stores the episodes of a library show with an announced season and a show only on My List', async () => {
    const library = await librarySeries({
      status: 'returning',
      seasons: {
        0: [airDateIn(-400), airDateIn(20)],
        1: [airDateIn(-700), airDateIn(-693)],
        2: [airDateIn(-300), airDateIn(-293)],
        3: [null, null],
      },
    })
    await myListSeries(9001, {
      status: 'in_production',
      seasons: { 1: [airDateIn(5), airDateIn(12), null] },
    })

    const summary = await run()

    expect(summary).toMatchObject({ read: 2, failed: 0, stoppedByTmdb: false })
    const show = await stored(library.tmdbId)
    // Reads from the latest started season, skips specials, and keeps only what is ahead.
    expect(calls).toContain(`season ${library.tmdbId} 2`)
    expect(calls).not.toContain(`season ${library.tmdbId} 1`)
    expect(calls).not.toContain(`season ${library.tmdbId} 0`)
    expect(show?.episodes).toEqual([
      expect.objectContaining({
        seasonNumber: 3,
        episodeNumber: 1,
        airDate: null,
      }),
      expect.objectContaining({
        seasonNumber: 3,
        episodeNumber: 2,
        airDate: null,
      }),
    ])
    expect(show?.baselineSeasons).toEqual([1, 2, 3])
    expect(show?.status).toBe('returning')
    expect(show?.dueAt).toEqual(
      new Date(NOW.getTime() + UPCOMING_READ_EVERY_MS),
    )

    const listOnly = await stored(9001)
    expect(listOnly?.title).toBe('Series 9001')
    expect(listOnly?.episodes.map((e) => e.airDate)).toEqual([
      airDateIn(5),
      airDateIn(12),
      null,
    ])
  })

  it('keeps the baseline and reads from the earliest stored season on the next read', async () => {
    const show = await librarySeries({
      status: 'returning',
      seasons: { 1: [airDateIn(-10)], 2: [airDateIn(30)] },
    })
    await run()
    expect((await stored(show.tmdbId))?.baselineSeasons).toEqual([1, 2])

    tmdbSeries.get(show.tmdbId)!.seasons[3] = [null]
    calls = []
    await run(new Date(NOW.getTime() + UPCOMING_READ_EVERY_MS))

    const row = await stored(show.tmdbId)
    expect(row?.baselineSeasons).toEqual([1, 2])
    expect(calls).toContain(`season ${show.tmdbId} 1`)
    expect(row?.episodes.map((e) => e.seasonNumber)).toEqual([1, 2, 3])
  })

  it('moves a waiting job earlier when TMDB moves its date earlier', async () => {
    const show = await librarySeries({
      status: 'returning',
      seasons: { 1: [airDateIn(-30), airDateIn(4)] },
    })
    const job = await waitingJob(show.tmdbId, 1, 2, airDateIn(10))

    const summary = await run()

    expect(summary.moved).toBe(1)
    const moved = await readJob(job.id)
    expect(moved.releaseAt).toEqual(releaseTimeForAirDate(airDateIn(4)))
    expect(moved.nextRankAt).toEqual(moved.releaseAt)
    expect(moved.status).toBe('queued')
  })

  it('ends a waiting job TMDB no longer lists, judging only the seasons it read', async () => {
    const show = await librarySeries({
      status: 'returning',
      seasons: { 1: [airDateIn(-30)], 2: [airDateIn(3)] },
    })
    const dropped = await waitingJob(show.tmdbId, 2, 5, airDateIn(10))
    // Season 4 is past the last season TMDB lists, so it is not read and the job is left alone.
    const unread = await waitingJob(show.tmdbId, 4, 1, airDateIn(10))

    const summary = await run()

    expect(summary.dropped).toBe(1)
    expect(await readJob(dropped.id)).toMatchObject({
      status: 'unavailable',
      error: EPISODE_GONE_REASON,
    })
    expect((await readJob(unread.id)).status).toBe('queued')
  })

  it('keeps an aired episode until it is in the library, its job ends, or 14 days pass', async () => {
    const show = await librarySeries({
      status: 'returning',
      seasons: {
        1: [airDateIn(-3), airDateIn(-3), airDateIn(-3), airDateIn(-20)],
      },
    })
    const inLibrary = await seed.insertEpisode(show.id, {
      seasonNumber: 1,
      episodeNumber: 1,
    })
    await seed.attachFile({ episodeId: inLibrary.id })
    const ended = await waitingJob(show.tmdbId, 1, 2, airDateIn(-3))
    await ctx.db
      .update(cinemaDownloadJobs)
      .set({ status: 'cancelled' })
      .where(eq(cinemaDownloadJobs.id, ended.id))

    await run()

    expect(
      (await stored(show.tmdbId))?.episodes.map((e) => e.episodeNumber),
    ).toEqual([3])
  })

  it('reads an ended show weekly and a returning one daily, and not before it is due', async () => {
    const ended = await librarySeries({
      status: 'ended',
      seasons: { 1: [airDateIn(-900)] },
    })
    await run()
    expect((await stored(ended.tmdbId))?.dueAt).toEqual(
      new Date(NOW.getTime() + UPCOMING_ENDED_READ_EVERY_MS),
    )

    calls = []
    const summary = await run(new Date(NOW.getTime() + 3 * DAY))
    expect(summary.read).toBe(0)
    expect(calls).toEqual([])

    await run(new Date(NOW.getTime() + UPCOMING_ENDED_READ_EVERY_MS))
    expect(calls).toContain(`series ${ended.tmdbId}`)
  })

  it('stops on a TMDB rate limit and leaves the rest due', async () => {
    const first = await librarySeries({
      status: 'returning',
      seasons: { 1: [airDateIn(2)] },
    })
    const second = await librarySeries({
      status: 'returning',
      seasons: { 1: [airDateIn(2)] },
    })
    failOn = (call) =>
      call === `series ${second.tmdbId}` || call === `series ${first.tmdbId}`
        ? new TmdbError('rate_limited', 'slow down', { status: 429 })
        : null

    const summary = await run()

    expect(summary).toMatchObject({ read: 0, stoppedByTmdb: true })
    expect(calls).toHaveLength(1)
    expect(await getAllUpcomingSeries(ctx.db)).toEqual([])
    expect(formatUpcomingSummary(summary)).toBe(
      'Stopped on TMDB rate limit or outage',
    )

    failOn = null
    expect((await run()).read).toBe(2)
  })

  it('reads from the first season when no season has started', async () => {
    await myListSeries(9100, {
      status: 'planned',
      seasons: { 1: [airDateIn(10)], 2: [null] },
    })

    await run()

    expect((await stored(9100))?.episodes.map((e) => e.seasonNumber)).toEqual([
      1, 2,
    ])
  })

  it('keeps stored episodes of a listed season TMDB did not return', async () => {
    const show = await librarySeries({
      status: 'returning',
      seasons: { 1: [airDateIn(-5)], 2: [airDateIn(8)] },
    })
    const job = await waitingJob(show.tmdbId, 2, 1, airDateIn(8))
    await run()

    tmdbSeries.get(show.tmdbId)!.unanswered = [2]
    await run(new Date(NOW.getTime() + UPCOMING_READ_EVERY_MS))

    expect(
      (await stored(show.tmdbId))?.episodes.map((e) => e.seasonNumber),
    ).toEqual([1, 2])
    expect((await readJob(job.id)).status).toBe('queued')
  })

  it('drops a stored series that left the library and every My List', async () => {
    await upsertUpcomingSeries(ctx.db, {
      tmdbId: 7777,
      title: 'Gone',
      posterPath: null,
      status: 'returning',
      dueAt: NOW,
      episodes: [],
      seasons: [1],
    })

    const summary = await run()

    expect(summary.removed).toBe(1)
    expect(await stored(7777)).toBeUndefined()
    expect(calls).toEqual([])
  })

  it('reads nothing without a TMDB key', async () => {
    await librarySeries({ status: 'returning', seasons: { 1: [airDateIn(2)] } })
    const noKey = createTestContext(database, { env: { TMDB_API_KEY: '' } })

    const summary = await sweepUpcomingSeries(noKey, { now: () => NOW })

    expect(summary.notConfigured).toBe(true)
    expect(formatUpcomingSummary(summary)).toBe('Skipped: no TMDB API key set')
  })
})
