import { randomUUID } from 'node:crypto'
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
} from '#test/support/cinema-objects.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase
const userId = randomUUID()

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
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
})
