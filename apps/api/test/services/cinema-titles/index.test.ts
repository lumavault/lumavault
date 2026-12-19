import { updateMovieDetails } from '#/data/cinema/movie/update-movie-details.js'
import type { ModuleContext } from '#/server/modules.js'
import { getOutsideTitle } from '#/services/cinema-titles/index.js'
import { titleDetails } from '#test/support/cinema-details.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let database: TestDatabase
let ctx: ModuleContext

const { insertMovie, attachFile } = cinemaSeed(() => ctx)

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
})

afterAll(async () => {
  await database.drop()
})

describe('getOutsideTitle', () => {
  it('serves stored basics unchecked when no TMDB client is configured', async () => {
    const library = await insertMovie({ tmdbId: 603 })
    await attachFile({ movieId: library.id })
    await updateMovieDetails(ctx.db, library.id, titleDetails(), new Date())

    const title = await getOutsideTitle({ db: ctx.db }, 'movie', 604)

    expect(title).toMatchObject({
      kind: 'movie',
      tmdbId: 604,
      checked: false,
      basics: { title: 'The Matrix Reloaded', year: 2003 },
      cast: [],
    })
  })
})
