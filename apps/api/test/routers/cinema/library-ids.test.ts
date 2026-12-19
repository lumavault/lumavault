import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { TmdbSearchResult } from '#/lib/tmdb/index.js'
import { libraryIdsFor } from '#/routers/cinema/library-ids.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ReturnType<typeof createTestContext>

const { insertMovie, insertSeries, insertEpisode, attachFile } = cinemaSeed(
  () => ctx,
)

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
})

beforeEach(async () => {
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(iamObjectClaims)
})

afterAll(async () => {
  await database.drop()
})

function hit(kind: TmdbSearchResult['kind'], tmdbId: number): TmdbSearchResult {
  return {
    tmdbId,
    kind,
    title: 'Hit',
    overview: '',
    releaseYear: null,
    posterPath: null,
    backdropPath: null,
  }
}

describe('libraryIdsFor', () => {
  it('maps playable movies and series by kind and TMDB ID', async () => {
    const movie = await insertMovie()
    await attachFile({ movieId: movie.id })
    const show = await insertSeries()
    const episode = await insertEpisode(show.id)
    await attachFile({ episodeId: episode.id })

    const results = [hit('movie', movie.tmdbId), hit('series', show.tmdbId)]
    const libraryId = await libraryIdsFor(ctx.db, results)

    expect(libraryId(results[0]!)).toBe(movie.id)
    expect(libraryId(results[1]!)).toBe(show.id)
  })

  it('leaves out titles with no playable file and unknown titles', async () => {
    const withoutFile = await insertMovie()
    const bareSeries = await insertSeries()
    await insertEpisode(bareSeries.id)

    const results = [
      hit('movie', withoutFile.tmdbId),
      hit('series', bareSeries.tmdbId),
      hit('movie', 999_999_001),
    ]
    const libraryId = await libraryIdsFor(ctx.db, results)

    for (const result of results) {
      expect(libraryId(result)).toBeUndefined()
    }
  })

  it('does not match a movie and a series that share a TMDB ID', async () => {
    const movie = await insertMovie()
    await attachFile({ movieId: movie.id })

    const libraryId = await libraryIdsFor(ctx.db, [
      hit('series', movie.tmdbId),
      hit('movie', movie.tmdbId),
    ])

    expect(libraryId(hit('series', movie.tmdbId))).toBeUndefined()
    expect(libraryId(hit('movie', movie.tmdbId))).toBe(movie.id)
  })

  it('returns a lookup that finds nothing for no results', async () => {
    const libraryId = await libraryIdsFor(ctx.db, [])
    expect(libraryId(hit('movie', 1))).toBeUndefined()
  })
})
