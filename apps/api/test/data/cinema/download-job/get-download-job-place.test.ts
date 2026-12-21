import { randomUUID } from 'node:crypto'
import {
  getQueuedDownloadJobPlaces,
  getQueuedDownloadJobsInOrder,
} from '#/data/cinema/download-job/get-download-job-place.js'
import type { NewDownloadJob } from '#/data/cinema/download-job/types.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
let nextMovieId = 1

// A job created the given minutes ago, so a test sets claim order by age.
async function queue(
  minutesAgo: number,
  options: Partial<NewDownloadJob> & {
    status?: 'queued' | 'downloading'
    withCandidates?: boolean
  } = {},
): Promise<string> {
  const [row] = await database.db
    .insert(cinemaDownloadJobs)
    .values({
      tmdbMovieId: nextMovieId++,
      displayTitle: 'Movie',
      kind: options.kind,
      priority: options.priority ?? 'high',
      mode: options.mode ?? 'when_ready',
      status: options.status ?? 'queued',
      candidates:
        options.withCandidates === false
          ? null
          : [
              {
                sourceId: randomUUID(),
                sourceName: 'Good',
                streamTitle: 'Movie 1080p',
                transport: 'https',
                httpsUrl: 'https://cdn.example/movie.mp4',
              },
            ],
      createdAt: new Date(Date.now() - minutesAgo * 60_000),
    })
    .returning()
  return row!.id
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaDownloadJobs)
})

describe('getQueuedDownloadJobPlaces', () => {
  it('counts every queued job ahead in claim order, including ones still finding a copy', async () => {
    const finding = await queue(5, { withCandidates: false })
    const held = await queue(4)
    await database.db
      .update(cinemaDownloadJobs)
      .set({ notBefore: new Date(Date.now() + 60_000) })
      .where(eq(cinemaDownloadJobs.id, held))
    const playNow = await queue(1, { mode: 'asap', priority: 'low' })
    const redownload = await queue(20, { kind: 'redownload' })
    const upgrade = await queue(10, { kind: 'upgrade' })
    const mine = await queue(3)
    await queue(6, { status: 'downloading' })

    const places = await getQueuedDownloadJobPlaces(database.db, [
      mine,
      finding,
      held,
      playNow,
      upgrade,
      redownload,
    ])
    expect(Object.fromEntries(places)).toEqual({
      [playNow]: 1,
      [finding]: 2,
      [held]: 3,
      [mine]: 4,
      [upgrade]: 5,
      [redownload]: 6,
    })
  })

  it('leaves out jobs that are not queued', async () => {
    const running = await queue(1, { status: 'downloading' })
    expect(await getQueuedDownloadJobPlaces(database.db, [running])).toEqual(
      new Map(),
    )
  })
})

describe('getQueuedDownloadJobsInOrder', () => {
  it('lists a season queued at once in season and episode order', async () => {
    const createdAt = new Date(Date.now() - 60_000)
    await database.db.insert(cinemaDownloadJobs).values(
      [
        [1, 2],
        [2, 1],
        [1, 1],
      ].map(([seasonNumber, episodeNumber]) => ({
        tmdbSeriesId: 7,
        seasonNumber,
        episodeNumber,
        displayTitle: 'Series',
        priority: 'high' as const,
        mode: 'when_ready' as const,
        createdAt,
      })),
    )

    const rows = await getQueuedDownloadJobsInOrder(database.db, 10)
    expect(rows.map((r) => `S${r.seasonNumber}E${r.episodeNumber}`)).toEqual([
      'S1E1',
      'S1E2',
      'S2E1',
    ])
  })
})
