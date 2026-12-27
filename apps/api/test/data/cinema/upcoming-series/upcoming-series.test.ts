import {
  getAllUpcomingSeries,
  getDueUpcomingSeries,
} from '#/data/cinema/upcoming-series/get-upcoming-series.js'
import type { UpcomingSeriesSave } from '#/data/cinema/upcoming-series/types.js'
import { upsertUpcomingSeries } from '#/data/cinema/upcoming-series/upsert-upcoming-series.js'
import { cinemaUpcomingSeries } from '#/db/schemas/cinema/upcoming.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase

const NOW = new Date('2026-12-26T12:00:00Z')

function series(
  overrides: Partial<UpcomingSeriesSave> = {},
): UpcomingSeriesSave {
  return {
    tmdbId: 1399,
    title: 'Dragon Watch',
    posterPath: '/dragon.jpg',
    status: 'returning',
    dueAt: NOW,
    episodes: [
      {
        seasonNumber: 3,
        episodeNumber: 1,
        tmdbEpisodeId: 5001,
        title: 'The Return',
        airDate: '2027-01-05',
      },
      {
        seasonNumber: 3,
        episodeNumber: 2,
        tmdbEpisodeId: 5002,
        title: 'Episode 2',
        airDate: null,
      },
    ],
    seasons: [0, 1, 2, 3],
    ...overrides,
  }
}

beforeAll(async () => {
  database = await createTestDatabase()
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaUpcomingSeries)
})

describe('upcoming series', () => {
  it('reads a saved series back with its episodes and baseline', async () => {
    await upsertUpcomingSeries(database.db, series())

    const [row] = await getAllUpcomingSeries(database.db)
    expect(row).toMatchObject({
      tmdbId: 1399,
      title: 'Dragon Watch',
      posterPath: '/dragon.jpg',
      status: 'returning',
      dueAt: NOW,
      episodes: series().episodes,
      baselineSeasons: [0, 1, 2, 3],
    })
  })

  it('replaces the episodes on a second save and keeps the first baseline', async () => {
    await upsertUpcomingSeries(database.db, series())
    const later = new Date('2026-12-27T12:00:00Z')
    const saved = await upsertUpcomingSeries(
      database.db,
      series({
        title: 'Dragon Watch (2024)',
        posterPath: null,
        status: 'ended',
        dueAt: later,
        episodes: [
          {
            seasonNumber: 4,
            episodeNumber: 1,
            tmdbEpisodeId: 6001,
            title: 'Season Four',
            airDate: '2027-06-01',
          },
        ],
        seasons: [0, 1, 2, 3, 4],
      }),
    )

    expect(saved).toMatchObject({
      title: 'Dragon Watch (2024)',
      posterPath: null,
      status: 'ended',
      dueAt: later,
      episodes: [
        {
          seasonNumber: 4,
          episodeNumber: 1,
          tmdbEpisodeId: 6001,
          title: 'Season Four',
          airDate: '2027-06-01',
        },
      ],
      baselineSeasons: [0, 1, 2, 3],
    })
    expect(await getAllUpcomingSeries(database.db)).toEqual([saved])
  })

  it('lists due series oldest due first, up to the limit', async () => {
    const hour = 60 * 60 * 1000
    await upsertUpcomingSeries(
      database.db,
      series({ tmdbId: 1, dueAt: new Date(NOW.getTime() - hour) }),
    )
    await upsertUpcomingSeries(
      database.db,
      series({ tmdbId: 2, dueAt: new Date(NOW.getTime() - 2 * hour) }),
    )
    await upsertUpcomingSeries(database.db, series({ tmdbId: 3, dueAt: NOW }))
    await upsertUpcomingSeries(
      database.db,
      series({ tmdbId: 4, dueAt: new Date(NOW.getTime() + hour) }),
    )

    const due = await getDueUpcomingSeries(database.db, { now: NOW, limit: 10 })
    expect(due.map((s) => s.tmdbId)).toEqual([2, 1, 3])

    const limited = await getDueUpcomingSeries(database.db, {
      now: NOW,
      limit: 2,
    })
    expect(limited.map((s) => s.tmdbId)).toEqual([2, 1])
  })

  it('lists every series by title', async () => {
    await upsertUpcomingSeries(
      database.db,
      series({ tmdbId: 1, title: 'Zeta' }),
    )
    await upsertUpcomingSeries(
      database.db,
      series({ tmdbId: 2, title: 'Alpha' }),
    )

    const all = await getAllUpcomingSeries(database.db)
    expect(all.map((s) => s.title)).toEqual(['Alpha', 'Zeta'])
  })
})
