import { randomUUID } from 'node:crypto'
import { createSource } from '#/data/cinema/source/create-source.js'
import { setSourceEnabled } from '#/data/cinema/source/update-source.js'
import { makeTitlesDue } from '#/data/cinema/title-availability/update-title-availability.js'
import {
  cinemaMediaFiles,
  cinemaMovies,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { cinemaSimilarTitles } from '#/db/schemas/cinema/discovery.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { cinemaTitleAvailability } from '#/db/schemas/cinema/title-availability.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type {
  AddonCandidate,
  AddonClient,
  AddonStreamTarget,
} from '#/lib/addons/index.js'
import {
  createTmdbClient,
  TmdbError,
  type TmdbSeasonSummary,
} from '#/lib/tmdb/index.js'
import {
  loadModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import {
  checkTitleAvailability,
  CINEMA_SOURCES_TITLE_AVAILABILITY_WORKER_ID,
  formatTitleAvailabilitySummary,
} from '#/workers/cinema-sources-title-availability/index.js'
import { createTestContext, signUp } from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2030-06-01T12:00:00Z')
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const LONG_AGO = new Date('2020-01-01T00:00:00Z')

// What the fake source does for each IMDb ID; anything not listed offers nothing.
type Behavior = 'offers' | 'fails'
let behaviors: Map<string, Behavior>
let asked: AddonStreamTarget[]
// Runs while a source is being asked, to change things mid-check.
let duringAsk: (() => Promise<void>) | null
// TMDB IDs TMDB does not know, and those whose lookups fail.
let unknownToTmdb: Set<number>
let tmdbFails: Set<number>
// Seasons TMDB lists per series TMDB ID.
let seasonsOf: Map<number, TmdbSeasonSummary[]>

let database: TestDatabase
let ctx: ModuleContext
let sourceId: string

const imdb = (tmdbId: number) => `tt${String(tmdbId).padStart(7, '0')}`

function candidate(): AddonCandidate {
  return {
    source: { kind: 'url', url: 'https://cdn.example/a.mkv' },
    label: 'a',
    filename: null,
    resolution: '1080p',
    releaseType: 'web',
    upscaled: false,
    is3d: false,
    languages: [],
    multiAudio: false,
    titleMatch: true,
    videoCodec: 'h264',
    audioCodec: null,
    container: null,
    hdr: null,
    sizeBytes: 1,
    sizeScope: 'file',
    seeders: 1,
    packScope: null,
    releaseGroup: null,
    bingeGroup: null,
  }
}

const fakeAddons: AddonClient = {
  async getManifest() {
    throw new Error('not used')
  },
  async getStreams(_url, target) {
    asked.push(target)
    await duringAsk?.()
    const behavior = behaviors.get(target.imdbId)
    if (behavior === 'fails') {
      throw new Error('source down')
    }
    return behavior === 'offers' ? [candidate()] : []
  },
  async getSeriesEpisodes() {
    return []
  },
}

function lookup<T>(id: number, value: T): T | null {
  if (tmdbFails.has(id)) {
    throw new TmdbError('unavailable', 'TMDB request failed')
  }
  return unknownToTmdb.has(id) ? null : value
}

function season(seasonNumber: number, episodeCount: number) {
  return { seasonNumber, name: `S${seasonNumber}`, episodeCount, airDate: null }
}

async function addTitles(
  titles: {
    kind: 'movie' | 'series'
    tmdbId: number
    answer?: 'yes' | 'no'
  }[],
) {
  await ctx.db.insert(cinemaTitleAvailability).values(
    titles.map((t) => ({
      kind: t.kind,
      tmdbId: t.tmdbId,
      answer: t.answer ?? ('unchecked' as const),
      dueAt: LONG_AGO,
    })),
  )
}

async function rowOf(kind: 'movie' | 'series', tmdbId: number) {
  const rows = await ctx.db.select().from(cinemaTitleAvailability)
  return rows.find((r) => r.kind === kind && r.tmdbId === tmdbId)!
}

const run = (batchSize = 10) =>
  checkTitleAvailability(ctx, { now: () => NOW, batchSize })

beforeAll(async () => {
  database = await createTestDatabase()
  const tmdb = {
    ...createTmdbClient({ apiKey: 'unused' }),
    async getMovieImdbId(id: number) {
      return lookup(id, imdb(id))
    },
    async getMovie(id: number) {
      return lookup(id, {
        tmdbId: id,
        title: `Movie ${id}`,
        overview: '',
        releaseYear: 2020,
        releaseDate: '2020-03-31',
        runtimeMinutes: 120,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
      })
    },
    async getSeriesImdbId(id: number) {
      return lookup(id, imdb(id))
    },
    async getSeries(id: number) {
      return lookup(id, {
        tmdbId: id,
        title: `Series ${id}`,
        overview: '',
        firstAirYear: 2020,
        status: null,
        nextEpisodeToAir: null,
        posterPath: null,
        backdropPath: null,
        originalLanguage: null,
        seasons: seasonsOf.get(id) ?? [],
      })
    },
    async getSeason() {
      return null
    },
  }
  ctx = createTestContext(database, { tmdb, addons: fakeAddons })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  behaviors = new Map()
  asked = []
  duringAsk = null
  unknownToTmdb = new Set()
  tmdbFails = new Set()
  seasonsOf = new Map()
  await ctx.db.delete(cinemaTitleAvailability)
  await ctx.db.delete(cinemaWatchProgress)
  await ctx.db.delete(cinemaSimilarTitles)
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(iamObjectClaims)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(cinemaSources)
  const source = await createSource(ctx.db, {
    manifestUrl: 'https://alpha.example/manifest.json',
    name: 'Alpha',
  })
  sourceId = source.id
})

describe('checkTitleAvailability', () => {
  it('stores yes, no and unknown and sets each next due time', async () => {
    behaviors.set(imdb(1), 'offers')
    behaviors.set(imdb(3), 'fails')
    unknownToTmdb.add(4)
    tmdbFails.add(5)
    await addTitles([
      { kind: 'movie', tmdbId: 1 },
      { kind: 'movie', tmdbId: 2 },
      { kind: 'movie', tmdbId: 3, answer: 'yes' },
      { kind: 'movie', tmdbId: 4 },
      { kind: 'movie', tmdbId: 5, answer: 'no' },
    ])

    const summary = await run()

    expect(summary).toEqual({ noSources: false, yes: 1, no: 2, unknown: 2 })
    expect(await rowOf('movie', 1)).toMatchObject({
      answer: 'yes',
      checkedAt: NOW,
      dueAt: new Date(NOW.getTime() + 7 * DAY_MS),
    })
    expect(await rowOf('movie', 2)).toMatchObject({
      answer: 'no',
      checkedAt: NOW,
      dueAt: new Date(NOW.getTime() + DAY_MS),
    })
    // A failed source or TMDB keeps the last answer and retries in an hour.
    expect(await rowOf('movie', 3)).toMatchObject({
      answer: 'yes',
      checkedAt: null,
      dueAt: new Date(NOW.getTime() + HOUR_MS),
    })
    expect(await rowOf('movie', 4)).toMatchObject({ answer: 'no' })
    expect(await rowOf('movie', 5)).toMatchObject({
      answer: 'no',
      checkedAt: null,
      dueAt: new Date(NOW.getTime() + HOUR_MS),
    })
  })

  it('checks a series by episode 1 of its first regular season', async () => {
    seasonsOf.set(10, [season(0, 3), season(3, 0), season(2, 8), season(4, 8)])
    seasonsOf.set(11, [season(0, 5)])
    behaviors.set(imdb(10), 'offers')
    await addTitles([
      { kind: 'series', tmdbId: 10 },
      { kind: 'series', tmdbId: 11 },
    ])

    await run()

    expect(asked).toEqual([
      expect.objectContaining({ imdbId: imdb(10), season: 2, episode: 1 }),
    ])
    expect((await rowOf('series', 10)).answer).toBe('yes')
    // Only specials on TMDB: no regular episode to ask for.
    expect((await rowOf('series', 11)).answer).toBe('no')
  })

  it('skips a title with a playable library file and checks an evicted one', async () => {
    const [kept, evicted] = await ctx.db
      .insert(cinemaMovies)
      .values([
        { tmdbId: 20, title: 'Kept' },
        { tmdbId: 21, title: 'Evicted' },
      ])
      .returning()
    const objectId = `obj-${randomUUID()}`
    await ctx.db
      .insert(iamObjectClaims)
      .values({ objectId, app: 'cinema', bytes: 1n })
    await ctx.db.insert(cinemaMediaFiles).values({
      objectId,
      filename: 'video.mp4',
      container: 'mp4',
      movieId: kept!.id,
    })
    expect(evicted).toBeDefined()
    await addTitles([
      { kind: 'movie', tmdbId: 20 },
      { kind: 'movie', tmdbId: 21 },
    ])

    await run()

    expect(asked.map((t) => t.imdbId)).toEqual([imdb(21)])
    expect((await rowOf('movie', 20)).answer).toBe('unchecked')
  })

  it('checks titles similar to recently watched ones first', async () => {
    const [watched] = await ctx.db
      .insert(cinemaMovies)
      .values({ tmdbId: 30, title: 'Watched' })
      .returning()
    const viewer = await signUp(ctx, 'viewer@example.com')
    await ctx.db
      .insert(cinemaWatchProgress)
      .values({ userId: viewer.id, movieId: watched!.id, finished: true })
    await ctx.db.insert(cinemaSimilarTitles).values({
      movieId: watched!.id,
      kind: 'movie',
      tmdbId: 32,
      title: 'Similar',
      position: 0,
    })
    // Without the seed, 31 would go first by TMDB ID.
    await addTitles([
      { kind: 'movie', tmdbId: 31, answer: 'no' },
      { kind: 'movie', tmdbId: 32, answer: 'no' },
    ])

    await run(1)

    expect(asked.map((t) => t.imdbId)).toEqual([imdb(32)])
  })

  it('keeps a title made due again by a source change during its check', async () => {
    const madeDueAt = new Date(NOW.getTime() + 1000)
    duringAsk = () => makeTitlesDue(ctx.db, 'yes', madeDueAt)
    await addTitles([{ kind: 'movie', tmdbId: 60, answer: 'yes' }])

    await run()

    expect(await rowOf('movie', 60)).toMatchObject({
      answer: 'yes',
      dueAt: madeDueAt,
    })
  })

  it('leaves source health alone', async () => {
    behaviors.set(imdb(40), 'fails')
    await addTitles([{ kind: 'movie', tmdbId: 40 }])

    await run()

    expect(asked).toHaveLength(1)
    const [source] = await ctx.db.select().from(cinemaSources)
    expect(source).toMatchObject({ lastCheckedAt: null, lastError: null })
  })

  it('checks nothing while no source is enabled', async () => {
    await setSourceEnabled(ctx.db, sourceId, false)
    await addTitles([{ kind: 'movie', tmdbId: 50 }])

    const summary = await run()

    expect(summary.noSources).toBe(true)
    expect(asked).toEqual([])
    expect((await rowOf('movie', 50)).answer).toBe('unchecked')
  })
})

describe('title availability worker', () => {
  it('shows in the worker list', async () => {
    const defs = workerDefinitions(await loadModules())
    expect(defs.map((d) => d.id)).toContain(
      CINEMA_SOURCES_TITLE_AVAILABILITY_WORKER_ID,
    )
  })

  it('summarizes a run for the Portal', () => {
    expect(
      formatTitleAvailabilitySummary({
        noSources: false,
        yes: 2,
        no: 1,
        unknown: 0,
      }),
    ).toBe('Checked 3 titles: 2 available, 1 not available, 0 unknown')
    expect(
      formatTitleAvailabilitySummary({
        noSources: true,
        yes: 0,
        no: 0,
        unknown: 0,
      }),
    ).toBe('No source enabled')
  })
})
