import { uuid } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { cinemaPendingReleases } from '#/db/schemas/cinema/quality.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  and,
  eq,
  exists,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import { mediaFileObjects } from './get-media-file-objects.js'

/** A media file that still names a whole MP4, with what decides whether the MP4 can go. */
export interface StoredMp4 {
  mediaFileId: string
  objectId: string
  filename: string
  sizeBytes: bigint
  movie: { title: string } | null
  episode: { seasonNumber: number; episodeNumber: number } | null
  series: { title: string } | null
  hasHlsVideo: boolean
  hasStoredAudio: boolean
  /** True when an audio track has no stored object, so it exists only inside the MP4. */
  hasAudioOnlyInMp4: boolean
  /** True when any object the file owns, the MP4 included, is released or waits to be. */
  hasReleasedObject: boolean
}

const mp4Claim = alias(iamObjectClaims, 'stored_mp4_claim')

/** Every media file that names an MP4, or only the given one. */
export async function listStoredMp4s(
  db: DbOrTx,
  mediaFileId?: string,
): Promise<StoredMp4[]> {
  const f = cinemaMediaFiles
  const objects = mediaFileObjects(db)
  const one = { one: sql`1` }
  const flag = (condition: SQL) => sql<boolean>`${condition}`
  const hasAudio = (condition: SQL) =>
    flag(
      exists(
        db
          .select(one)
          .from(cinemaAudioTracks)
          .where(and(eq(cinemaAudioTracks.mediaFileId, f.id), condition)),
      ),
    )

  const rows = await db
    .select({
      file: { id: f.id, objectId: f.objectId, filename: f.filename },
      sizeBytes: mp4Claim.bytes,
      movie: { title: cinemaMovies.title },
      episode: {
        seasonNumber: cinemaEpisodes.seasonNumber,
        episodeNumber: cinemaEpisodes.episodeNumber,
      },
      series: { title: cinemaSeries.title },
      hasHlsVideo: flag(
        exists(
          db
            .select(one)
            .from(cinemaVideoVariants)
            .where(eq(cinemaVideoVariants.mediaFileId, f.id)),
        ),
      ),
      hasStoredAudio: hasAudio(isNotNull(cinemaAudioTracks.objectId)),
      hasAudioOnlyInMp4: hasAudio(isNull(cinemaAudioTracks.objectId)),
      hasReleasedObject: flag(
        exists(
          db
            .select(one)
            .from(objects)
            .innerJoin(
              iamObjectClaims,
              eq(iamObjectClaims.objectId, objects.objectId),
            )
            .leftJoin(
              cinemaPendingReleases,
              eq(cinemaPendingReleases.objectId, objects.objectId),
            )
            .where(
              and(
                eq(objects.mediaFileId, f.id),
                or(
                  isNotNull(iamObjectClaims.releasedAt),
                  isNotNull(cinemaPendingReleases.objectId),
                ),
              ),
            ),
        ),
      ),
    })
    .from(f)
    // The foreign key means every MP4 has a claim, released or not.
    .innerJoin(mp4Claim, eq(mp4Claim.objectId, f.objectId))
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(mediaFileId ? eq(f.id, uuid(mediaFileId)) : undefined)

  return rows.map(({ file, ...rest }) => ({
    ...rest,
    mediaFileId: file.id,
    objectId: file.objectId!,
    filename: file.filename,
  }))
}
