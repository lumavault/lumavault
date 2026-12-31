import { createSkippedEpisode } from '#/data/cinema/skipped-episode/create-skipped-episode.js'
import { deleteMySkippedEpisodes } from '#/data/cinema/skipped-episode/delete-skipped-episode.js'
import { getSkippedEpisodes } from '#/data/cinema/skipped-episode/get-skipped-episode.js'
import type { EpisodeTarget } from '#/data/cinema/skipped-episode/types.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaSkippedEpisodes } from '#/db/schemas/cinema/auto-queue.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase

function episode(episodeNumber: number, seasonNumber = 1): EpisodeTarget {
  return { kind: 'episode', tmdbSeriesId: 1396, seasonNumber, episodeNumber }
}

beforeAll(async () => {
  database = await createTestDatabase()
  await database.db.insert(user).values([
    { id: 'alice', name: 'Alice', email: 'alice@example.com' },
    { id: 'bob', name: 'Bob', email: 'bob@example.com' },
  ])
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaSkippedEpisodes)
})

describe('skipped episodes', () => {
  it("skips for one viewer, or for every viewer, and only the episode's own number", async () => {
    await createSkippedEpisode(database.db, 'alice', episode(4))
    await createSkippedEpisode(database.db, null, episode(5))
    const asked = [episode(4), episode(5), episode(4, 2)]

    const forAlice = await getSkippedEpisodes(database.db, 'alice', asked)
    expect(forAlice).toHaveLength(2)
    expect(forAlice).toEqual(expect.arrayContaining([episode(4), episode(5)]))
    expect(await getSkippedEpisodes(database.db, 'bob', asked)).toEqual([
      episode(5),
    ])
    expect(await getSkippedEpisodes(database.db, 'alice', [])).toEqual([])
  })

  it('keeps one row when the same skip is saved twice', async () => {
    for (const userId of ['alice', null]) {
      await createSkippedEpisode(database.db, userId, episode(4))
      await createSkippedEpisode(database.db, userId, episode(4))
    }
    expect(await database.db.select().from(cinemaSkippedEpisodes)).toHaveLength(
      2,
    )
  })

  it("deletes only the viewer's own skips of the given episodes", async () => {
    await createSkippedEpisode(database.db, 'alice', episode(4))
    await createSkippedEpisode(database.db, 'alice', episode(5))
    await createSkippedEpisode(database.db, 'bob', episode(4))
    await createSkippedEpisode(database.db, null, episode(6))

    await deleteMySkippedEpisodes(database.db, 'alice', [])
    await deleteMySkippedEpisodes(database.db, 'alice', [
      episode(4),
      episode(6),
    ])
    const rows = await database.db.select().from(cinemaSkippedEpisodes)
    expect(rows.map((r) => [r.userId, r.episodeNumber])).toEqual(
      expect.arrayContaining([
        ['alice', 5],
        ['bob', 4],
        [null, 6],
      ]),
    )
    expect(rows).toHaveLength(3)
  })
})
