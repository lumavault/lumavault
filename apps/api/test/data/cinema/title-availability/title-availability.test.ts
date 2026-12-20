import { recordUncheckedTitles } from '#/data/cinema/title-availability/create-title-availability.js'
import {
  getAvailableTitles,
  getDueTitles,
} from '#/data/cinema/title-availability/get-title-availability.js'
import { updateTitleAvailability } from '#/data/cinema/title-availability/update-title-availability.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaSimilarTitles } from '#/db/schemas/cinema/discovery.js'
import { cinemaTitleAvailability } from '#/db/schemas/cinema/title-availability.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaTitleAvailability)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(iamObjectClaims)
  await database.db.delete(cinemaMovies)
  await database.db.delete(cinemaSeries)
})

const movie = (tmdbId: number) => ({ kind: 'movie' as const, tmdbId })
const series = (tmdbId: number) => ({ kind: 'series' as const, tmdbId })
// Ahead of the clock, so rows recorded as due now are due.
const now = new Date(Date.now() + 60_000)
const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000)
const later = at(7 * 24)

async function rows() {
  return database.db.select().from(cinemaTitleAvailability)
}

describe('recordUncheckedTitles', () => {
  it('records new titles as unchecked and leaves known titles alone', async () => {
    await recordUncheckedTitles(database.db, [movie(1)])
    await updateTitleAvailability(
      database.db,
      [{ title: movie(1), answer: 'yes', dueAt: later }],
      now,
    )
    const before = await rows()

    await recordUncheckedTitles(database.db, [movie(1), series(1)])

    const after = await rows()
    expect(after.find((r) => r.kind === 'movie')).toEqual(before[0])
    expect(after.find((r) => r.kind === 'series')).toMatchObject({
      answer: 'unchecked',
      checkedAt: null,
    })
  })
})

describe('updateTitleAvailability', () => {
  it('stores yes and no with the check time, and keeps the last answer on unknown', async () => {
    await recordUncheckedTitles(database.db, [movie(1), movie(2)])
    await updateTitleAvailability(
      database.db,
      [
        { title: movie(1), answer: 'yes', dueAt: later },
        { title: movie(2), answer: 'no', dueAt: later },
      ],
      now,
    )
    const retry = at(1)
    await updateTitleAvailability(
      database.db,
      [{ title: movie(1), answer: 'unknown', dueAt: retry }],
      at(0.5),
    )

    const byId = new Map((await rows()).map((r) => [r.tmdbId, r]))
    expect(byId.get(1)).toMatchObject({
      answer: 'yes',
      checkedAt: now,
      dueAt: retry,
    })
    expect(byId.get(2)).toMatchObject({
      answer: 'no',
      checkedAt: now,
      dueAt: later,
    })
  })
})

describe('getAvailableTitles', () => {
  it('returns only the asked titles marked yes', async () => {
    await recordUncheckedTitles(database.db, [
      movie(1),
      movie(2),
      movie(3),
      series(1),
      series(4),
    ])
    await updateTitleAvailability(
      database.db,
      [
        { title: movie(1), answer: 'yes', dueAt: later },
        { title: movie(2), answer: 'no', dueAt: later },
        { title: series(1), answer: 'yes', dueAt: later },
        { title: series(4), answer: 'yes', dueAt: later },
      ],
      now,
    )

    const found = await getAvailableTitles(database.db, [
      movie(1),
      movie(2),
      movie(3),
      movie(4),
      series(1),
    ])

    expect(found).toHaveLength(2)
    expect(found).toEqual(expect.arrayContaining([movie(1), series(1)]))
    expect(await getAvailableTitles(database.db, [])).toEqual([])
  })
})

describe('getDueTitles', () => {
  it('lists unchecked titles first, then the seeds similar titles, then the rest', async () => {
    const [seed] = await database.db
      .insert(cinemaMovies)
      .values({ tmdbId: 900, title: 'Seed' })
      .returning()
    await database.db
      .insert(cinemaSimilarTitles)
      .values([
        { movieId: seed!.id, position: 0, ...series(30), title: 'Seed match' },
      ])
    await recordUncheckedTitles(database.db, [
      movie(10),
      movie(20),
      series(30),
      movie(40),
    ])
    const early = at(-2)
    const notYet = at(22)
    await updateTitleAvailability(
      database.db,
      [
        { title: movie(20), answer: 'no', dueAt: early },
        { title: series(30), answer: 'yes', dueAt: now },
        { title: movie(40), answer: 'yes', dueAt: notYet },
      ],
      early,
    )

    const due = await getDueTitles(database.db, {
      now,
      seeds: [{ kind: 'movie', id: seed!.id }],
      limit: 10,
    })
    // Without seeds the rest go by due time alone.
    const unseeded = await getDueTitles(database.db, {
      now,
      seeds: [],
      limit: 10,
    })
    const limited = await getDueTitles(database.db, {
      now,
      seeds: [],
      limit: 1,
    })

    expect(due).toEqual([movie(10), series(30), movie(20)])
    expect(unseeded).toEqual([movie(10), movie(20), series(30)])
    expect(limited).toEqual([movie(10)])
  })

  it('skips titles with a playable library file and keeps evicted ones', async () => {
    const [playable] = await database.db
      .insert(cinemaMovies)
      .values([
        { tmdbId: 1, title: 'Playable' },
        { tmdbId: 2, title: 'Evicted' },
      ])
      .returning()
    const [show] = await database.db
      .insert(cinemaSeries)
      .values({ tmdbId: 3, title: 'Show' })
      .returning()
    const [episode] = await database.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: show!.id,
        tmdbId: 31,
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Pilot',
      })
      .returning()
    await database.db.insert(iamObjectClaims).values([
      { objectId: 'obj-movie', app: 'cinema', bytes: 1n },
      { objectId: 'obj-episode', app: 'cinema', bytes: 1n },
    ])
    await database.db.insert(cinemaMediaFiles).values([
      {
        objectId: 'obj-movie',
        filename: 'movie.mp4',
        movieId: playable!.id,
        container: 'mp4',
      },
      {
        objectId: 'obj-episode',
        filename: 'pilot.mp4',
        episodeId: episode!.id,
        container: 'mp4',
      },
    ])
    // Same TMDB ID as the playable series, but a movie, so it stays due.
    await recordUncheckedTitles(database.db, [
      movie(1),
      movie(2),
      series(3),
      movie(3),
    ])

    const due = await getDueTitles(database.db, { now, seeds: [], limit: 10 })

    expect(due).toEqual([movie(2), movie(3)])
  })
})
