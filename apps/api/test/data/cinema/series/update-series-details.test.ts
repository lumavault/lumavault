import { updateMovieDetails } from '#/data/cinema/movie/update-movie-details.js'
import { getSeriesDueForDetails } from '#/data/cinema/series/get-series-details.js'
import {
  updateSeriesDetails,
  updateSeriesDetailsFailure,
} from '#/data/cinema/series/update-series-details.js'
import { cinemaMovies, cinemaSeries } from '#/db/schemas/cinema.js'
import {
  cinemaCredits,
  cinemaPeople,
  cinemaSimilarTitles,
  cinemaTitleGenres,
} from '#/db/schemas/cinema/discovery.js'
import { titleDetails } from '#test/support/cinema-details.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const NOW = new Date('2026-12-01T00:00:00Z')

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database.drop()
})

describe('series details', () => {
  it('saves a series with creators and shares people with movies', async () => {
    const [series] = await database.db
      .insert(cinemaSeries)
      .values({ tmdbId: 1399, title: 'Some Series' })
      .returning()
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({ tmdbId: 603, title: 'Some Movie' })
      .returning()

    expect(
      (await getSeriesDueForDetails(database.db, { now: NOW, limit: 5 })).map(
        (s) => s.id,
      ),
    ).toEqual([series!.id])

    await updateMovieDetails(database.db, movie!.id, titleDetails(), NOW)
    expect(
      await updateSeriesDetails(
        database.db,
        series!.id,
        titleDetails({ ageRating: 'TV-MA' }),
        NOW,
      ),
    ).toBe(true)

    const [stored] = await database.db
      .select()
      .from(cinemaSeries)
      .where(eq(cinemaSeries.id, series!.id))
    expect(stored!.ageRating).toBe('TV-MA')
    expect(stored!.trailers).toHaveLength(2)
    expect(stored!.detailsNextFetchAt!.getTime()).toBeGreaterThan(NOW.getTime())

    const credits = await database.db
      .select({ role: cinemaCredits.role })
      .from(cinemaCredits)
      .where(eq(cinemaCredits.seriesId, series!.id))
    expect(credits.map((c) => c.role).sort()).toEqual([
      'cast',
      'cast',
      'creator',
    ])
    expect(await database.db.select().from(cinemaPeople)).toHaveLength(3)
    expect(
      await database.db
        .select()
        .from(cinemaTitleGenres)
        .where(eq(cinemaTitleGenres.seriesId, series!.id)),
    ).toHaveLength(2)
    expect(
      await database.db
        .select()
        .from(cinemaSimilarTitles)
        .where(eq(cinemaSimilarTitles.seriesId, series!.id)),
    ).toHaveLength(2)

    expect(
      await getSeriesDueForDetails(database.db, { now: NOW, limit: 5 }),
    ).toEqual([])

    await updateSeriesDetailsFailure(database.db, series!.id, NOW)
    const [failed] = await database.db
      .select()
      .from(cinemaSeries)
      .where(eq(cinemaSeries.id, series!.id))
    expect(failed!.detailsFailures).toBe(1)
    expect(failed!.ageRating).toBe('TV-MA')
  })
})
