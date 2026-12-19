import { getMoviesDueForDetails } from '#/data/cinema/movie/get-movie-details.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-12-01T00:00:00Z')
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000)

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaMovies)
})

async function createMovie(
  tmdbId: number,
  createdAt: Date,
  detailsNextFetchAt: Date | null,
): Promise<void> {
  await database.db
    .insert(cinemaMovies)
    .values({ tmdbId, title: `Movie ${tmdbId}`, createdAt, detailsNextFetchAt })
}

describe('getMoviesDueForDetails', () => {
  it('returns never-fetched movies newest first, then past-due ones earliest first', async () => {
    await createMovie(1, minutes(-300), minutes(-10))
    await createMovie(2, minutes(-200), null)
    await createMovie(3, minutes(-400), minutes(-60))
    await createMovie(4, minutes(-1), null)
    await createMovie(5, minutes(-500), minutes(30))

    const due = await getMoviesDueForDetails(database.db, {
      now: NOW,
      limit: 10,
    })

    expect(due.map((m) => m.tmdbId)).toEqual([4, 2, 3, 1])
    expect(due[0]).toMatchObject({
      tmdbId: 4,
      originalLanguage: null,
      detailsFailures: 0,
      detailsNextFetchAt: null,
    })
  })

  it('puts a newly added movie ahead of older never-fetched ones and honors the limit', async () => {
    await createMovie(1, minutes(-300), null)
    await createMovie(2, minutes(-200), null)
    await createMovie(3, minutes(-100), minutes(-5))

    expect(
      (await getMoviesDueForDetails(database.db, { now: NOW, limit: 2 })).map(
        (m) => m.tmdbId,
      ),
    ).toEqual([2, 1])

    await createMovie(4, NOW, null)

    expect(
      (await getMoviesDueForDetails(database.db, { now: NOW, limit: 1 })).map(
        (m) => m.tmdbId,
      ),
    ).toEqual([4])
  })
})
