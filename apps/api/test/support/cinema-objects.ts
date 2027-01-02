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

/** Gives a media file a claimed HLS video, which is what makes it playable. */
export async function addHlsVideo(
  { db }: { db: TestDatabase['db'] },
  mediaFileId: string,
  bytes = 1000n,
): Promise<string> {
  const objectId = `obj-${randomUUID()}`
  await db.insert(iamObjectClaims).values({ objectId, app: 'cinema', bytes })
  await db.insert(cinemaVideoVariants).values({ mediaFileId, objectId })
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
  hls: string
  fallback: string
  stereoFallback: string
}

// A file that owns a video variant of 2000 bytes, a surround track of 300 with an AAC fallback of
// 100 and a stereo fallback of 25, a stereo track of 400, and a subtitle of 50, 2875 bytes in all.
export const OBJECTS_TOTAL_BYTES = 2875n

export async function addFileWithObjects(
  database: TestDatabase,
  target: { movieId: string } | { episodeId: string },
): Promise<FileObjects> {
  const [file] = await database.db
    .insert(cinemaMediaFiles)
    .values({ filename: 'video.mp4', ...target })
    .returning()
  const mediaFileId = file!.id
  const hls = await addHlsVideo(database, mediaFileId, 2000n)
  const fallback = await claimObject(database, 100n)
  const stereoFallback = await claimObject(database, 25n)
  await database.db.insert(cinemaAudioTracks).values([
    {
      mediaFileId,
      streamIndex: 0,
      channels: 6,
      objectId: await claimObject(database, 300n),
      aacFallbackObjectId: fallback,
      stereoFallbackObjectId: stereoFallback,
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
  return { mediaFileId, hls, fallback, stereoFallback }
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
