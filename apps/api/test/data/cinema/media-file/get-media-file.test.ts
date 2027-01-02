import { randomUUID } from 'node:crypto'
import { listStoredMediaFileObjects } from '#/data/cinema/media-file/get-media-file-objects.js'
import {
  getMediaFileById,
  getMediaFilePage,
} from '#/data/cinema/media-file/get-media-file.js'
import { getPlayableSeriesById } from '#/data/cinema/series/get-series.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaSubtitleTracks,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  addEpisode,
  addFileWithObjects,
  addMovie,
  OBJECTS_TOTAL_BYTES,
  releaseObject,
} from '#test/support/cinema-objects.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
const userId = randomUUID()

beforeAll(async () => {
  database = await createTestDatabase()
  await database.db
    .insert(user)
    .values({ id: userId, name: 'Viewer', email: `${userId}@example.com` })
})

afterAll(async () => {
  await database?.drop()
})

beforeEach(async () => {
  await database.db.delete(cinemaSubtitleTracks)
  await database.db.delete(cinemaAudioTracks)
  await database.db.delete(cinemaMediaFiles)
  await database.db.delete(cinemaEpisodes)
  await database.db.delete(cinemaSeries)
  await database.db.delete(cinemaMovies)
  await database.db.delete(iamObjectClaims)
})

describe('media file sizes', () => {
  it('sizes a file at every object it owns, by ID and in the library list', async () => {
    const movie = await addMovie(database, 1)
    const { mediaFileId } = await addFileWithObjects(database, {
      movieId: movie.id,
    })

    const byId = await getMediaFileById(database.db, mediaFileId)
    const page = await getMediaFilePage(database.db, {
      filter: 'all',
      limit: 10,
    })

    expect(byId?.sizeBytes).toBe(OBJECTS_TOTAL_BYTES)
    expect(page.map((row) => row.sizeBytes)).toEqual([OBJECTS_TOTAL_BYTES])
  })

  it('lists each track before its AAC and then its stereo fallback', async () => {
    const movie = await addMovie(database, 1)
    const { mediaFileId } = await addFileWithObjects(database, {
      movieId: movie.id,
    })

    const objects = await listStoredMediaFileObjects(database.db, mediaFileId)

    expect(
      objects
        .filter(({ audio }) => audio)
        .map((o) => [o.sizeBytes, o.isAacFallback, o.isStereoFallback]),
    ).toEqual([
      [300n, false, false],
      [100n, true, false],
      [25n, false, true],
      [400n, false, false],
    ])
  })

  it('sizes a series at every object of its episodes', async () => {
    const { series, episode } = await addEpisode(database, 5, 1)
    await addFileWithObjects(database, { episodeId: episode.id })
    const second = await database.db
      .insert(cinemaEpisodes)
      .values({
        seriesId: series.id,
        tmdbId: 999,
        seasonNumber: 1,
        episodeNumber: 2,
        title: 'Episode 2',
      })
      .returning()
    await addFileWithObjects(database, { episodeId: second[0]!.id })

    const summary = await getPlayableSeriesById(database.db, series.id, userId)

    expect(summary?.totalSizeBytes).toBe(OBJECTS_TOTAL_BYTES * 2n)
    expect(summary?.totalEpisodeCount).toBe(2)
  })

  it('leaves released objects out of file and series sizes alike', async () => {
    const { series, episode } = await addEpisode(database, 6, 1)
    const { mediaFileId, fallback } = await addFileWithObjects(database, {
      episodeId: episode.id,
    })
    await releaseObject(database, fallback)

    const file = await getMediaFileById(database.db, mediaFileId)
    const summary = await getPlayableSeriesById(database.db, series.id, userId)

    expect(file?.sizeBytes).toBe(OBJECTS_TOTAL_BYTES - 100n)
    expect(summary?.totalSizeBytes).toBe(file?.sizeBytes)
  })
})
