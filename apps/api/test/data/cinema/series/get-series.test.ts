import { getSeriesByTmdbIds } from '#/data/cinema/series/get-series.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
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

describe('getSeriesByTmdbIds', () => {
  it('reads evicted series too, counting only playable episodes', async () => {
    const [partly, evicted] = await database.db
      .insert(cinemaSeries)
      .values([
        { tmdbId: 10, title: 'Partly Stored' },
        { tmdbId: 20, title: 'Evicted' },
      ])
      .returning()
    const episodes = await database.db
      .insert(cinemaEpisodes)
      .values([
        {
          seriesId: partly!.id,
          tmdbId: 11,
          seasonNumber: 1,
          episodeNumber: 1,
          title: 'One',
        },
        {
          seriesId: partly!.id,
          tmdbId: 12,
          seasonNumber: 1,
          episodeNumber: 2,
          title: 'Two',
        },
        {
          seriesId: evicted!.id,
          tmdbId: 21,
          seasonNumber: 1,
          episodeNumber: 1,
          title: 'Gone',
        },
      ])
      .returning()
    await database.db
      .insert(iamObjectClaims)
      .values({ objectId: 'obj-one', app: 'cinema', bytes: 1n })
    await database.db.insert(cinemaMediaFiles).values({
      objectId: 'obj-one',
      filename: 'one.mp4',
      episodeId: episodes[0]!.id,
      container: 'mp4',
    })

    const found = await getSeriesByTmdbIds(
      database.db,
      [10, 20, 30],
      crypto.randomUUID(),
    )
    const byTitle = new Map(found.map((s) => [s.title, s]))

    expect([...byTitle.keys()].sort()).toEqual(['Evicted', 'Partly Stored'])
    expect(byTitle.get('Partly Stored')!.totalEpisodeCount).toBe(1)
    expect(byTitle.get('Partly Stored')!.addedAt).not.toBeNull()
    expect(byTitle.get('Evicted')!.totalEpisodeCount).toBe(0)
    expect(byTitle.get('Evicted')!.addedAt).toBeNull()
    expect(
      await getSeriesByTmdbIds(database.db, [], crypto.randomUUID()),
    ).toEqual([])
  })
})
