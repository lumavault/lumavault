import type { DbOrTx } from '#/db/index.js'
import {
  cinemaAudioTracks,
  cinemaMediaFiles,
  cinemaSubtitleTracks,
} from '#/db/schemas/cinema.js'
import { isNotNull, sql } from 'drizzle-orm'
import { unionAll, type AnyPgColumn } from 'drizzle-orm/pg-core'

/**
 * Every Storage Gateway object a media file owns, one row each: the stored MP4, the HLS
 * video, every audio rendition, and every subtitle. Columns are mediaFileId, objectId, and
 * isVideo, true for the MP4 and the HLS video. Column aliases are unique because Drizzle writes
 * them unqualified, so a name shared with a joined table would be ambiguous. Join it to object claims to size a file, so
 * sizes and eviction count the same objects.
 */
export function mediaFileObjects(db: DbOrTx) {
  const f = cinemaMediaFiles
  const objects = (
    mediaFileId: AnyPgColumn,
    objectId: AnyPgColumn,
    isVideo: boolean,
  ) => ({
    mediaFileId: sql<string>`${mediaFileId}`.as('owner_file_id'),
    objectId: sql<string>`${objectId}`.as('owned_object_id'),
    isVideo: sql<boolean>`${sql.raw(String(isVideo))}`.as('owned_is_video'),
  })
  return unionAll(
    db.select(objects(f.id, f.objectId, true)).from(f),
    db
      .select(objects(f.id, f.hlsVideoObjectId, true))
      .from(f)
      .where(isNotNull(f.hlsVideoObjectId)),
    db
      .select(
        objects(
          cinemaAudioTracks.mediaFileId,
          cinemaAudioTracks.objectId,
          false,
        ),
      )
      .from(cinemaAudioTracks)
      .where(isNotNull(cinemaAudioTracks.objectId)),
    db
      .select(
        objects(
          cinemaSubtitleTracks.mediaFileId,
          cinemaSubtitleTracks.objectId,
          false,
        ),
      )
      .from(cinemaSubtitleTracks),
  ).as('media_file_objects')
}
