import { randomUUID } from 'node:crypto'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaSubtitleTracks,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'

export async function claimObject(
  database: TestDatabase,
  bytes: bigint,
): Promise<string> {
  const objectId = `obj-${randomUUID()}`
  await database.db
    .insert(iamObjectClaims)
    .values({ objectId, app: 'cinema', bytes })
  return objectId
}

export async function releaseObject(database: TestDatabase, objectId: string) {
  await database.db
    .update(iamObjectClaims)
    .set({ releasedAt: new Date() })
    .where(eq(iamObjectClaims.objectId, objectId))
}

export interface FileObjects {
  mediaFileId: string
  mp4: string
  hls: string
  fallback: string
}

// A file that owns an MP4 of 1000 bytes, a video variant of 2000, two audio objects of 300 and
// 400, an AAC fallback of 100, and a subtitle of 50, 3850 bytes in all.
export const OBJECTS_TOTAL_BYTES = 3850n

export async function addFileWithObjects(
  database: TestDatabase,
  target: { movieId: string } | { episodeId: string },
): Promise<FileObjects> {
  const mp4 = await claimObject(database, 1000n)
  const hls = await claimObject(database, 2000n)
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({
      objectId: mp4,
      filename: 'video.mp4',
      container: 'mp4',
      ...target,
    })
    .returning()
  const mediaFileId = file!.id
  await database.db
    .insert(cinemaVideoVariants)
    .values({ mediaFileId, objectId: hls })
  const fallback = await claimObject(database, 100n)
  await database.db.insert(cinemaAudioTracks).values([
    {
      mediaFileId,
      streamIndex: 0,
      objectId: await claimObject(database, 300n),
      aacFallbackObjectId: fallback,
    },
    {
      mediaFileId,
      streamIndex: 1,
      objectId: await claimObject(database, 400n),
    },
  ])
  await database.db.insert(cinemaSubtitleTracks).values({
    mediaFileId,
    objectId: await claimObject(database, 50n),
  })
  return { mediaFileId, mp4, hls, fallback }
}

export async function addMovie(database: TestDatabase, tmdbId: number) {
  const [movie] = await database.db
    .insert(cinemaMovies)
    .values({ tmdbId, title: `Movie ${tmdbId}` })
    .returning()
  return movie!
}

export async function addEpisode(
  database: TestDatabase,
  tmdbId: number,
  episodeNumber: number,
) {
  const [series] = await database.db
    .insert(cinemaSeries)
    .values({ tmdbId, title: `Series ${tmdbId}` })
    .returning()
  const [episode] = await database.db
    .insert(cinemaEpisodes)
    .values({
      seriesId: series!.id,
      tmdbId: tmdbId * 100 + episodeNumber,
      seasonNumber: 1,
      episodeNumber,
      title: `Episode ${episodeNumber}`,
    })
    .returning()
  return { series: series!, episode: episode! }
}
