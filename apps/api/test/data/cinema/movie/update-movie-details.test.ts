import { DETAILS_REFRESH_AGE_MS } from '#/data/cinema/constants.js'
import {
  updateMovieDetails,
  updateMovieDetailsFailure,
} from '#/data/cinema/movie/update-movie-details.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import {
  cinemaCredits,
  cinemaGenres,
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
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-12-01T00:00:00Z')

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
  await database.db.delete(cinemaPeople)
  await database.db.delete(cinemaGenres)
})

async function createMovie(tmdbId = 603): Promise<string> {
  const [row] = await database.db
    .insert(cinemaMovies)
    .values({ tmdbId, title: `Movie ${tmdbId}` })
    .returning()
  return row!.id
}

async function getMovie(id: string) {
  const [row] = await database.db
    .select()
    .from(cinemaMovies)
    .where(eq(cinemaMovies.id, id))
  return row!
}

// Everything stored for a movie, without generated IDs, so two saves can be compared.
async function storedDetails(movieId: string) {
  const db = database.db
  const movie = await getMovie(movieId)
  const genres = await db
    .select({ tmdbId: cinemaGenres.tmdbId, name: cinemaGenres.name })
    .from(cinemaTitleGenres)
    .innerJoin(cinemaGenres, eq(cinemaGenres.id, cinemaTitleGenres.genreId))
    .where(eq(cinemaTitleGenres.movieId, movieId))
    .orderBy(asc(cinemaGenres.tmdbId))
  const credits = await db
    .select({
      tmdbId: cinemaPeople.tmdbId,
      name: cinemaPeople.name,
      photoPath: cinemaPeople.photoPath,
      role: cinemaCredits.role,
      character: cinemaCredits.character,
      position: cinemaCredits.position,
    })
    .from(cinemaCredits)
    .innerJoin(cinemaPeople, eq(cinemaPeople.id, cinemaCredits.personId))
    .where(eq(cinemaCredits.movieId, movieId))
    .orderBy(asc(cinemaCredits.role), asc(cinemaCredits.position))
  const similar = await db
    .select({
      position: cinemaSimilarTitles.position,
      kind: cinemaSimilarTitles.kind,
      tmdbId: cinemaSimilarTitles.tmdbId,
      title: cinemaSimilarTitles.title,
      year: cinemaSimilarTitles.year,
      overview: cinemaSimilarTitles.overview,
      posterPath: cinemaSimilarTitles.posterPath,
      backdropPath: cinemaSimilarTitles.backdropPath,
    })
    .from(cinemaSimilarTitles)
    .where(eq(cinemaSimilarTitles.movieId, movieId))
    .orderBy(asc(cinemaSimilarTitles.position))
  return {
    ageRating: movie.ageRating,
    tmdbScore: movie.tmdbScore,
    trailers: movie.trailers,
    genres,
    credits,
    similar,
  }
}

describe('updateMovieDetails', () => {
  it('saves the fields, trailers, genres, credits and similar titles, and records success', async () => {
    const movieId = await createMovie()
    await database.db
      .update(cinemaMovies)
      .set({ detailsFailures: 3, detailsNextFetchAt: NOW })
      .where(eq(cinemaMovies.id, movieId))

    expect(
      await updateMovieDetails(database.db, movieId, titleDetails(), NOW),
    ).toBe(true)

    const stored = await storedDetails(movieId)
    expect(stored.ageRating).toBe('R')
    expect(stored.tmdbScore).toBeCloseTo(8.2)
    expect(stored.trailers).toEqual([
      { youtubeKey: 'vKQi3bBA1y8', name: 'Official Trailer' },
      { youtubeKey: 'm8e-FF8MsqU', name: 'Teaser' },
    ])
    expect(stored.genres).toEqual([
      { tmdbId: 28, name: 'Action' },
      { tmdbId: 878, name: 'Science Fiction' },
    ])
    expect(stored.credits).toEqual([
      {
        tmdbId: 6384,
        name: 'Keanu Reeves',
        photoPath: '/k.jpg',
        role: 'cast',
        character: 'Neo',
        position: 0,
      },
      {
        tmdbId: 2975,
        name: 'Laurence Fishburne',
        photoPath: null,
        role: 'cast',
        character: null,
        position: 1,
      },
      {
        tmdbId: 9340,
        name: 'Lana Wachowski',
        photoPath: '/l.jpg',
        role: 'director',
        character: null,
        position: 0,
      },
    ])
    expect(
      stored.similar.map((s) => [s.position, s.kind, s.tmdbId, s.year]),
    ).toEqual([
      [0, 'movie', 604, 2003],
      [1, 'series', 1399, null],
    ])

    const movie = await getMovie(movieId)
    expect(movie.detailsFailures).toBe(0)
    expect(movie.detailsNextFetchAt).toEqual(
      new Date(NOW.getTime() + DETAILS_REFRESH_AGE_MS),
    )
  })

  it('gives the same rows when saved twice', async () => {
    const movieId = await createMovie()
    await updateMovieDetails(database.db, movieId, titleDetails(), NOW)
    const first = await storedDetails(movieId)
    const people = await database.db.select().from(cinemaPeople)

    await updateMovieDetails(database.db, movieId, titleDetails(), NOW)

    expect(await storedDetails(movieId)).toEqual(first)
    expect(await database.db.select().from(cinemaPeople)).toEqual(people)
    expect(await database.db.select().from(cinemaGenres)).toHaveLength(2)
  })

  it('replaces what was stored and keeps people no longer credited', async () => {
    const movieId = await createMovie()
    await updateMovieDetails(database.db, movieId, titleDetails(), NOW)

    await updateMovieDetails(
      database.db,
      movieId,
      titleDetails({
        genres: [{ tmdbId: 18, name: 'Drama' }],
        ageRating: null,
        score: null,
        cast: [
          {
            tmdbId: 6384,
            name: 'Keanu Reeves',
            profilePath: '/new.jpg',
            character: 'Thomas',
          },
        ],
        crew: [],
        trailers: [],
        similar: [],
      }),
      NOW,
    )

    const stored = await storedDetails(movieId)
    expect(stored).toEqual({
      ageRating: null,
      tmdbScore: null,
      trailers: [],
      genres: [{ tmdbId: 18, name: 'Drama' }],
      credits: [
        {
          tmdbId: 6384,
          name: 'Keanu Reeves',
          photoPath: '/new.jpg',
          role: 'cast',
          character: 'Thomas',
          position: 0,
        },
      ],
      similar: [],
    })
    expect(await database.db.select().from(cinemaPeople)).toHaveLength(3)
  })

  it('skips people and genres with a blank name instead of failing the save', async () => {
    const movieId = await createMovie()
    const details = titleDetails()
    await updateMovieDetails(
      database.db,
      movieId,
      titleDetails({
        genres: [...details.genres, { tmdbId: 99, name: '  ' }],
        cast: [
          { tmdbId: 1, name: '   ', profilePath: null, character: 'Extra' },
          ...details.cast,
        ],
      }),
      NOW,
    )

    const stored = await storedDetails(movieId)
    expect(stored.genres.map((g) => g.tmdbId)).toEqual([28, 878])
    expect(
      stored.credits
        .filter((c) => c.role === 'cast')
        .map((c) => [c.tmdbId, c.position]),
    ).toEqual([
      [6384, 0],
      [2975, 1],
    ])
  })

  it('stores a person shared by two titles once', async () => {
    const first = await createMovie(603)
    const second = await createMovie(604)
    await updateMovieDetails(database.db, first, titleDetails(), NOW)
    await updateMovieDetails(database.db, second, titleDetails(), NOW)

    const keanu = await database.db
      .select()
      .from(cinemaPeople)
      .where(eq(cinemaPeople.tmdbId, 6384))
    expect(keanu).toHaveLength(1)
    const credits = await database.db
      .select()
      .from(cinemaCredits)
      .where(eq(cinemaCredits.personId, keanu[0]!.id))
    expect(credits).toHaveLength(2)
  })

  it('leaves the movie unchanged when the save fails partway', async () => {
    const movieId = await createMovie()
    await updateMovieDetails(database.db, movieId, titleDetails(), NOW)
    const before = await storedDetails(movieId)
    const movieBefore = await getMovie(movieId)

    // A TMDB ID of 0 breaks a check on similar titles, the last write of the save.
    const bad = titleDetails({
      ageRating: 'PG',
      genres: [{ tmdbId: 18, name: 'Drama' }],
      similar: [{ ...titleDetails().similar[0]!, tmdbId: 0 }],
    })
    await expect(
      updateMovieDetails(database.db, movieId, bad, new Date()),
    ).rejects.toThrow()

    expect(await storedDetails(movieId)).toEqual(before)
    expect(await getMovie(movieId)).toEqual(movieBefore)
  })

  it('returns false for a movie that does not exist', async () => {
    expect(
      await updateMovieDetails(
        database.db,
        '00000000-0000-4000-8000-000000000000',
        titleDetails(),
        NOW,
      ),
    ).toBe(false)
    expect(await database.db.select().from(cinemaPeople)).toHaveLength(0)
  })
})

describe('updateMovieDetailsFailure', () => {
  it('counts the failure and backs off further each time, keeping the details', async () => {
    const movieId = await createMovie()
    await updateMovieDetails(database.db, movieId, titleDetails(), NOW)
    const before = await storedDetails(movieId)

    await updateMovieDetailsFailure(database.db, movieId, NOW)
    const once = await getMovie(movieId)
    await updateMovieDetailsFailure(database.db, movieId, NOW)
    const twice = await getMovie(movieId)

    expect(once.detailsFailures).toBe(1)
    expect(twice.detailsFailures).toBe(2)
    // 1 minute, then 2 minutes, each varied by up to 20 percent.
    const waitOnce = once.detailsNextFetchAt!.getTime() - NOW.getTime()
    const waitTwice = twice.detailsNextFetchAt!.getTime() - NOW.getTime()
    expect(waitOnce).toBeGreaterThanOrEqual(48_000)
    expect(waitOnce).toBeLessThanOrEqual(72_000)
    expect(waitTwice).toBeGreaterThanOrEqual(96_000)
    expect(waitTwice).toBeLessThanOrEqual(144_000)
    expect(twice.updatedAt).toEqual(once.updatedAt)
    expect(await storedDetails(movieId)).toEqual(before)
  })
})
