import { getEvictionFiles } from '#/data/cinema/eviction/get-eviction-files.js'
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
  addFileWithObjects,
  addMovie,
  OBJECTS_TOTAL_BYTES,
  releaseObject,
} from '#test/support/cinema-objects.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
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

describe('getEvictionFiles', () => {
  it('sizes a title at every object it owns', async () => {
    const movie = await addMovie(database, 1)
    const { mediaFileId } = await addFileWithObjects(database, {
      movieId: movie.id,
    })

    const files = await getEvictionFiles(database.db, new Date(0))

    expect(files).toHaveLength(1)
    expect(files[0]!.mediaFileId).toBe(mediaFileId)
    expect(files[0]!.sizeBytes).toBe(OBJECTS_TOTAL_BYTES)
  })

  it('still lists a title whose MP4 claim is released while its HLS video is active', async () => {
    const movie = await addMovie(database, 1)
    const { mp4 } = await addFileWithObjects(database, { movieId: movie.id })
    await releaseObject(database, mp4)

    const files = await getEvictionFiles(database.db, new Date(0))

    expect(files).toHaveLength(1)
    expect(files[0]!.sizeBytes).toBe(OBJECTS_TOTAL_BYTES - 1000n)
  })

  it('leaves out a title with no active video object', async () => {
    const movie = await addMovie(database, 1)
    const { mp4, hls } = await addFileWithObjects(database, {
      movieId: movie.id,
    })
    await releaseObject(database, mp4)
    await releaseObject(database, hls)

    expect(await getEvictionFiles(database.db, new Date(0))).toEqual([])
  })
})
