import { getCreditedPeopleByName } from '#/data/cinema/person/get-person.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { cinemaCredits, cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database.drop()
})

describe('getCreditedPeopleByName', () => {
  it('finds credited people by part of their name, ignoring case, up to the limit', async () => {
    const [movie] = await database.db
      .insert(cinemaMovies)
      .values({ tmdbId: 1, title: 'Arrival' })
      .returning()
    const people = await database.db
      .insert(cinemaPeople)
      .values([
        { tmdbId: 1, name: 'Amy Adams' },
        { tmdbId: 2, name: 'Ansel Adams' },
        // Stored, but credited on nothing.
        { tmdbId: 3, name: 'Douglas Adams' },
      ])
      .returning()
    await database.db.insert(cinemaCredits).values(
      people.slice(0, 2).map((p) => ({
        personId: p.id,
        movieId: movie!.id,
        role: 'cast' as const,
        position: 0,
      })),
    )

    const both = { movies: true, series: true }
    const names = async (
      text: string,
      limit: number,
      kinds: { movies: boolean; series: boolean } = both,
    ) =>
      (await getCreditedPeopleByName(database.db, text, kinds, limit))
        .map((p) => p.name)
        .sort()

    expect(await names('ADAMS', 5)).toEqual(['Amy Adams', 'Ansel Adams'])
    expect(await names('amy', 5)).toEqual(['Amy Adams'])
    expect(await names('adams', 1)).toHaveLength(1)
    expect(await names('douglas', 5)).toEqual([])
    // Credited only on a movie, so a series-only search does not see them.
    expect(await names('amy', 5, { movies: false, series: true })).toEqual([])
    expect(await names('amy', 5, { movies: true, series: false })).toEqual([
      'Amy Adams',
    ])
  })
})
