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
  claimObject,
  OBJECTS_TOTAL_BYTES,
  releaseObject,
} from '#test/support/cinema-objects.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { inArray } from 'drizzle-orm'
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

  it('drops a released audio or subtitle object from the size', async () => {
    const movie = await addMovie(database, 1)
    await addFileWithObjects(database, { movieId: movie.id })
    await database.db
      .update(iamObjectClaims)
      .set({ releasedAt: new Date() })
      .where(inArray(iamObjectClaims.bytes, [300n, 50n]))

    const files = await getEvictionFiles(database.db, new Date(0))

    expect(files[0]!.sizeBytes).toBe(OBJECTS_TOTAL_BYTES - 350n)
  })

  it('sizes and lists a file that has only an MP4', async () => {
    const movie = await addMovie(database, 1)
    const objectId = await claimObject(database, 1000n)
    await database.db.insert(cinemaMediaFiles).values({
      objectId,
      filename: 'video.mp4',
      container: 'mp4',
      movieId: movie.id,
    })

    const files = await getEvictionFiles(database.db, new Date(0))

    expect(files.map((f) => f.sizeBytes)).toEqual([1000n])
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
