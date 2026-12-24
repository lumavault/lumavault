import {
  getReleaseHistoryForTarget,
  getShowPreferredLayout,
} from '#/data/cinema/release-history/get-release-history.js'
import {
  recordReleaseFailure,
  recordReleaseMissingAudio,
  recordReleaseSuccess,
} from '#/data/cinema/release-history/upsert-release-history.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const HASH_A = 'a'.repeat(40)
const HASH_B = 'b'.repeat(40)
const HASH_C = 'c'.repeat(40)
const HASH_UPPER = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
})

afterAll(async () => {
  await database.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaReleaseHistory)
  await database.db.delete(cinemaSources)
})

async function createSource(name = 'Torrentio'): Promise<string> {
  const [row] = await database.db
    .insert(cinemaSources)
    .values({
      manifestUrl: `https://${name.toLowerCase()}.example/manifest.json`,
      name,
    })
    .returning()
  return row!.id
}

describe('release history data layer', () => {
  it('records movie success, normalizes infoHash, and updates counts on repeat', async () => {
    const sourceId = await createSource()
    const t1 = new Date('2026-06-01T10:00:00Z')
    const t2 = new Date('2026-06-01T12:00:00Z')

    const first = await recordReleaseSuccess(database.db, {
      target: { kind: 'movie', tmdbMovieId: 603 },
      infoHash: HASH_UPPER,
      stallCount: 1,
      sourceId,
      trackers: ['udp://tracker.one:80'],
      matchedPreset: '1080p',
      videoCodec: 'h264',
      container: 'mp4',
      releaseType: 'web',
      releaseGroup: 'FLUX',
      bingeGroup: 'torrentio|1080p|FLUX',
      now: t1,
    })

    expect(first).toMatchObject({
      tmdbMovieId: 603,
      tmdbSeriesId: null,
      seasonNumber: null,
      infoHash: HASH_UPPER.toLowerCase(),
      status: 'good',
      successCount: 1,
      failureCount: 0,
      stallCount: 1,
      sourceId,
      trackers: ['udp://tracker.one:80'],
      matchedPreset: '1080p',
      videoCodec: 'h264',
      container: 'mp4',
      releaseType: 'web',
      releaseGroup: 'FLUX',
      bingeGroup: 'torrentio|1080p|FLUX',
      lastUsedAt: t1,
    })

    // A second success without releaseGroup keeps earlier confirmed metadata.
    const second = await recordReleaseSuccess(database.db, {
      target: { kind: 'movie', tmdbMovieId: 603 },
      infoHash: HASH_UPPER.toLowerCase(),
      stallCount: 2,
      matchedPreset: '4k',
      now: t2,
    })

    expect(second.id).toBe(first.id)
    expect(second).toMatchObject({
      status: 'good',
      successCount: 2,
      failureCount: 0,
      stallCount: 3,
      sourceId,
      trackers: ['udp://tracker.one:80'],
      matchedPreset: '4k',
      releaseGroup: 'FLUX',
      lastUsedAt: t2,
    })
  })

  it('marks a release bad on a single failure and clears bad on later success', async () => {
    const t1 = new Date('2026-06-01T10:00:00Z')
    const t2 = new Date('2026-06-01T11:00:00Z')
    const t3 = new Date('2026-06-01T12:00:00Z')

    const failed = await recordReleaseFailure(database.db, {
      target: { kind: 'movie', tmdbMovieId: 603 },
      infoHash: HASH_A,
      releaseGroup: 'BADGRP',
      now: t1,
    })
    expect(failed).toMatchObject({
      status: 'bad',
      successCount: 0,
      failureCount: 1,
      releaseGroup: 'BADGRP',
      lastUsedAt: t1,
    })

    const recovered = await recordReleaseSuccess(database.db, {
      target: { kind: 'movie', tmdbMovieId: 603 },
      infoHash: HASH_A,
      matchedPreset: '1080p',
      now: t2,
    })
    expect(recovered.id).toBe(failed.id)
    expect(recovered).toMatchObject({
      status: 'good',
      successCount: 1,
      failureCount: 1,
      releaseGroup: 'BADGRP',
      matchedPreset: '1080p',
      lastUsedAt: t2,
    })

    // A single later failure marks it bad again.
    const failedAgain = await recordReleaseFailure(database.db, {
      target: { kind: 'movie', tmdbMovieId: 603 },
      infoHash: HASH_A,
      now: t3,
    })
    expect(failedAgain.id).toBe(failed.id)
    expect(failedAgain).toMatchObject({
      status: 'bad',
      successCount: 1,
      failureCount: 2,
      lastUsedAt: t3,
    })
  })

  it('upserts season rows and null-season multi-season packs on their partial unique indexes', async () => {
    const seasonFirst = await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: 1396, seasonNumber: 1 },
      infoHash: HASH_A,
      packScope: 'season',
    })
    const seasonSecond = await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: 1396, seasonNumber: 1 },
      infoHash: HASH_A,
      packScope: 'season',
    })
    expect(seasonSecond.id).toBe(seasonFirst.id)
    expect(seasonSecond.successCount).toBe(2)

    // Multi-season pack (seasonNumber null) must conflict on the null-season partial index.
    const seriesFirst = await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: 1396, seasonNumber: null },
      infoHash: HASH_B,
      packScope: 'series',
    })
    const seriesSecond = await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: 1396, seasonNumber: null },
      infoHash: HASH_B,
      packScope: 'series',
    })
    expect(seriesSecond.id).toBe(seriesFirst.id)
    expect(seriesSecond.successCount).toBe(2)
    expect(seriesSecond.seasonNumber).toBeNull()
  })

  it('returns season and multi-season rows for a series target, and good show layout rows', async () => {
    const t1 = new Date('2026-06-01T10:00:00Z')
    const t2 = new Date('2026-06-01T11:00:00Z')
    const t3 = new Date('2026-06-01T12:00:00Z')
    const t4 = new Date('2026-06-01T13:00:00Z')

    await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: 1396, seasonNumber: 1 },
      infoHash: HASH_A,
      packScope: 'season',
      releaseGroup: 'FLUX',
      now: t1,
    })
    await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: 1396, seasonNumber: null },
      infoHash: HASH_B,
      packScope: 'series',
      releaseGroup: 'NTb',
      now: t2,
    })
    await recordReleaseFailure(database.db, {
      target: { kind: 'series', tmdbSeriesId: 1396, seasonNumber: 1 },
      infoHash: HASH_C,
      now: t3,
    })
    // Another season on the same show and another show entirely.
    await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: 1396, seasonNumber: 2 },
      infoHash: HASH_A,
      packScope: 'season',
      releaseGroup: 'FLUX',
      now: t4,
    })
    await recordReleaseSuccess(database.db, {
      target: { kind: 'series', tmdbSeriesId: 9999, seasonNumber: 1 },
      infoHash: HASH_A,
      packScope: 'season',
      now: t4,
    })

    const season1 = await getReleaseHistoryForTarget(database.db, {
      kind: 'series',
      tmdbSeriesId: 1396,
      seasonNumber: 1,
    })
    expect(season1.map((r) => [r.infoHash, r.seasonNumber, r.status])).toEqual([
      [HASH_C, 1, 'bad'],
      [HASH_B, null, 'good'],
      [HASH_A, 1, 'good'],
    ])

    // Season 3 still sees the multi-season pack (seasonNumber null).
    const season3 = await getReleaseHistoryForTarget(database.db, {
      kind: 'series',
      tmdbSeriesId: 1396,
      seasonNumber: 3,
    })
    expect(season3.map((r) => r.infoHash)).toEqual([HASH_B])

    // Show preferred layout returns only good rows for show 1396, most recently used first.
    const layout = await getShowPreferredLayout(database.db, 1396)
    expect(layout.map((r) => [r.infoHash, r.seasonNumber])).toEqual([
      [HASH_A, 2],
      [HASH_B, null],
      [HASH_A, 1],
    ])
    expect(await getShowPreferredLayout(database.db, 1396, 2)).toHaveLength(2)
  })

  it('drops missing sourceId on write and nulls sourceId when a source is deleted', async () => {
    const dropped = await recordReleaseSuccess(database.db, {
      target: { kind: 'movie', tmdbMovieId: 603 },
      infoHash: HASH_A,
      sourceId: '00000000-0000-4000-8000-000000000099',
    })
    expect(dropped.sourceId).toBeNull()

    const sourceId = await createSource('Removable')
    const linked = await recordReleaseSuccess(database.db, {
      target: { kind: 'movie', tmdbMovieId: 603 },
      infoHash: HASH_B,
      sourceId,
    })
    expect(linked.sourceId).toBe(sourceId)

    await database.db
      .delete(cinemaSources)
      .where(eq(cinemaSources.id, sourceId))

    const rows = await getReleaseHistoryForTarget(database.db, {
      kind: 'movie',
      tmdbMovieId: 603,
    })
    const surviving = rows.find((r) => r.id === linked.id)
    expect(surviving).toBeDefined()
    expect(surviving!.sourceId).toBeNull()
  })

  it('adds up the languages a release lacks without judging it, and keeps them when it is', async () => {
    const release = {
      target: { kind: 'movie' as const, tmdbMovieId: 603 },
      infoHash: HASH_A,
    }
    const row = async () =>
      (await getReleaseHistoryForTarget(database.db, release.target))[0]!

    await recordReleaseMissingAudio(database.db, {
      ...release,
      languages: ['en'],
    })
    await recordReleaseMissingAudio(database.db, {
      ...release,
      languages: ['hi', 'en'],
    })
    expect((await row()).status).toBeNull()
    expect((await row()).missingAudio.sort()).toEqual(['en', 'hi'])

    await recordReleaseSuccess(database.db, release)
    expect((await row()).status).toBe('good')
    expect((await row()).missingAudio.sort()).toEqual(['en', 'hi'])
  })
})
