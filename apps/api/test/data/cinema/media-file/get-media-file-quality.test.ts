import { getMediaFileQualityByTarget } from '#/data/cinema/media-file/get-media-file-quality.js'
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
} from '#test/support/cinema-objects.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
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

// Records the quality a downloaded copy is probed at.
async function probe(mediaFileId: string) {
  await database.db
    .update(cinemaMediaFiles)
    .set({
      height: 1080,
      videoCodec: 'h264',
      durationMs: 7_200_000n,
      matchedPreset: '1080p',
    })
    .where(eq(cinemaMediaFiles.id, mediaFileId))
}

describe('getMediaFileQualityByTarget', () => {
  it('finds the stored copy of a movie and of an episode by TMDB IDs', async () => {
    const movie = await addMovie(database, 11)
    const movieFile = await addFileWithObjects(database, { movieId: movie.id })
    await probe(movieFile.mediaFileId)
    const { episode } = await addEpisode(database, 22, 3)
    const episodeFile = await addFileWithObjects(database, {
      episodeId: episode.id,
    })
    await probe(episodeFile.mediaFileId)

    const probed = { matchedPreset: '1080p', durationMs: 7_200_000n }
    expect(
      await getMediaFileQualityByTarget(database.db, {
        kind: 'movie',
        tmdbMovieId: 11,
      }),
    ).toEqual(probed)
    expect(
      await getMediaFileQualityByTarget(database.db, {
        kind: 'episode',
        tmdbSeriesId: 22,
        seasonNumber: 1,
        episodeNumber: 3,
      }),
    ).toEqual(probed)
  })

  it('has no quality for a copy that was never probed, and nothing for a title with no file', async () => {
    const movie = await addMovie(database, 11)
    await addFileWithObjects(database, { movieId: movie.id })
    await addEpisode(database, 22, 3)

    expect(
      await getMediaFileQualityByTarget(database.db, {
        kind: 'movie',
        tmdbMovieId: 11,
      }),
    ).toEqual({ matchedPreset: null, durationMs: null })
    expect(
      await getMediaFileQualityByTarget(database.db, {
        kind: 'episode',
        tmdbSeriesId: 22,
        seasonNumber: 1,
        episodeNumber: 3,
      }),
    ).toBeNull()
    expect(
      await getMediaFileQualityByTarget(database.db, {
        kind: 'movie',
        tmdbMovieId: 99,
      }),
    ).toBeNull()
  })
})
