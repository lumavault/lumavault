import { randomUUID } from 'node:crypto'
import { user } from '#/db/schemas/auth.js'
import { cinemaMovies, cinemaSeries } from '#/db/schemas/cinema.js'
import {
  cinemaCredits,
  cinemaGenres,
  cinemaMyList,
  cinemaPeople,
  cinemaSimilarTitles,
  cinemaTitleGenres,
} from '#/db/schemas/cinema/discovery.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase
let nextTmdbId = 1

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database?.drop()
})

async function constraintOf(promise: Promise<unknown>): Promise<string> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  return (err as { cause?: { constraint?: string } }).cause?.constraint ?? ''
}

async function createUser(): Promise<string> {
  const id = randomUUID()
  await database.db
    .insert(user)
    .values({ id, name: 'Viewer', email: `${id}@example.com` })
  return id
}

async function createMovie() {
  const [movie] = await database.db
    .insert(cinemaMovies)
    .values({ tmdbId: nextTmdbId++, title: 'Arrival' })
    .returning()
  return movie!
}

async function createSeries() {
  const [series] = await database.db
    .insert(cinemaSeries)
    .values({ tmdbId: nextTmdbId++, title: 'Andor' })
    .returning()
  return series!
}

async function createGenre() {
  const [genre] = await database.db
    .insert(cinemaGenres)
    .values({ tmdbId: nextTmdbId++, name: 'Drama' })
    .returning()
  return genre!
}

async function createPerson() {
  const [person] = await database.db
    .insert(cinemaPeople)
    .values({ tmdbId: nextTmdbId++, name: 'Amy Adams' })
    .returning()
  return person!
}

type Title = { movieId: string } | { seriesId: string }

// Links one genre, credit, similar title and My List row to a title.
async function linkEverything(title: Title, userId: string) {
  const genre = await createGenre()
  const person = await createPerson()
  await database.db
    .insert(cinemaTitleGenres)
    .values({ ...title, genreId: genre.id })
  await database.db
    .insert(cinemaCredits)
    .values({ ...title, personId: person.id, role: 'cast', position: 0 })
  await database.db.insert(cinemaSimilarTitles).values({
    ...title,
    position: 0,
    kind: 'movie',
    tmdbId: nextTmdbId++,
    title: 'Contact',
  })
  await database.db.insert(cinemaMyList).values({ ...title, userId })
  return { genre, person }
}

// Counts the title's genre links, credits, similar titles and My List rows.
async function countLinks(title: Title) {
  const column = 'movieId' in title ? 'movie_id' : 'series_id'
  const id = 'movieId' in title ? title.movieId : title.seriesId
  const tables = ['title_genres', 'credits', 'similar_titles', 'my_list']
  return Promise.all(
    tables.map(async (table) => {
      const res = await database.db.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier('cinema')}.${sql.identifier(table)} where ${sql.identifier(column)} = ${id}`,
      )
      return res.rows[0]!.n
    }),
  )
}

describe('title details columns', () => {
  it('defaults a new title to never fetched with no trailers', async () => {
    const movie = await createMovie()
    expect(movie.detailsNextFetchAt).toBeNull()
    expect(movie.detailsFailures).toBe(0)
    expect(movie.trailers).toEqual([])
    expect(movie.ageRating).toBeNull()
    expect(movie.tmdbScore).toBeNull()
  })

  it('refuses a score outside 0 to 10 and a blank age rating', async () => {
    const movie = await createMovie()
    expect(
      await constraintOf(
        database.db
          .update(cinemaMovies)
          .set({ tmdbScore: 11 })
          .where(eq(cinemaMovies.id, movie.id)),
      ),
    ).toBe('movies_tmdb_score_range')
    const series = await createSeries()
    expect(
      await constraintOf(
        database.db
          .update(cinemaSeries)
          .set({ ageRating: ' ' })
          .where(eq(cinemaSeries.id, series.id)),
      ),
    ).toBe('series_age_rating_nonempty')
  })
})

describe('title links', () => {
  it('refuses a link to both a movie and a series, or to neither', async () => {
    const movie = await createMovie()
    const series = await createSeries()
    const userId = await createUser()
    expect(
      await constraintOf(
        database.db
          .insert(cinemaMyList)
          .values({ userId, movieId: movie.id, seriesId: series.id }),
      ),
    ).toBe('my_list_exactly_one_title')
    const genre = await createGenre()
    expect(
      await constraintOf(
        database.db.insert(cinemaTitleGenres).values({ genreId: genre.id }),
      ),
    ).toBe('title_genres_exactly_one_title')
  })

  it('keeps one My List row per viewer and title', async () => {
    const movie = await createMovie()
    const userId = await createUser()
    await database.db.insert(cinemaMyList).values({ userId, movieId: movie.id })
    expect(
      await constraintOf(
        database.db.insert(cinemaMyList).values({ userId, movieId: movie.id }),
      ),
    ).toBe('my_list_user_movie_unique')
  })

  it('lets a person hold several roles on a title but each role once', async () => {
    const series = await createSeries()
    const person = await createPerson()
    await database.db.insert(cinemaCredits).values([
      {
        seriesId: series.id,
        personId: person.id,
        role: 'creator',
        position: 0,
      },
      {
        seriesId: series.id,
        personId: person.id,
        role: 'cast',
        character: 'Cassian',
        position: 0,
      },
    ])
    expect(
      await constraintOf(
        database.db.insert(cinemaCredits).values({
          seriesId: series.id,
          personId: person.id,
          role: 'cast',
          position: 1,
        }),
      ),
    ).toBe('credits_series_person_role_unique')
    expect(
      await constraintOf(
        database.db.insert(cinemaCredits).values({
          seriesId: series.id,
          personId: (await createPerson()).id,
          role: 'creator',
          character: 'Nobody',
          position: 1,
        }),
      ),
    ).toBe('credits_character_only_for_cast')
  })

  it('deletes every link when a movie or series is deleted, but keeps people and genres', async () => {
    const userId = await createUser()
    const movie = await createMovie()
    const series = await createSeries()
    const fromMovie = await linkEverything({ movieId: movie.id }, userId)
    await linkEverything({ seriesId: series.id }, userId)
    expect(await countLinks({ movieId: movie.id })).toEqual([1, 1, 1, 1])
    expect(await countLinks({ seriesId: series.id })).toEqual([1, 1, 1, 1])

    await database.db.delete(cinemaMovies).where(eq(cinemaMovies.id, movie.id))
    await database.db.delete(cinemaSeries).where(eq(cinemaSeries.id, series.id))

    expect(await countLinks({ movieId: movie.id })).toEqual([0, 0, 0, 0])
    expect(await countLinks({ seriesId: series.id })).toEqual([0, 0, 0, 0])
    expect(
      await database.db.$count(
        cinemaPeople,
        eq(cinemaPeople.id, fromMovie.person.id),
      ),
    ).toBe(1)
    expect(
      await database.db.$count(
        cinemaGenres,
        eq(cinemaGenres.id, fromMovie.genre.id),
      ),
    ).toBe(1)
  })
})

describe('people', () => {
  it('finds a person by part of their name through the trigram index', async () => {
    await createPerson()
    const res = await database.db.execute<{ indexdef: string }>(sql`
      select indexdef from pg_indexes
      where schemaname = 'cinema' and indexname = 'people_name_trgm_idx'
    `)
    expect(res.rows[0]?.indexdef).toContain('gin_trgm_ops')
    const found = await database.db.execute<{ name: string }>(sql`
      select name from cinema.people where name ilike '%my ad%'
    `)
    expect(found.rows.map((r) => r.name)).toContain('Amy Adams')
  })
})
