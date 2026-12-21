import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaAudioTracks,
  cinemaMediaFiles,
  cinemaSubtitleTracks,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { eq, isNotNull, sql } from 'drizzle-orm'
import { unionAll, type AnyPgColumn } from 'drizzle-orm/pg-core'

/**
 * Every Storage Gateway object a media file owns, one row each: the stored MP4 when it has one,
 * every video variant, every audio rendition and its AAC fallback, and every subtitle. Columns
 * are mediaFileId, objectId, and isVideo, true for the MP4 and the video variants. Join it to
 * object claims to size a file, so sizes and eviction count the same objects. Column aliases
 * are unique because Drizzle writes them unqualified, so a name shared with a joined table
 * would be ambiguous.
 */
export function mediaFileObjects(db: DbOrTx) {
  const f = cinemaMediaFiles
  const a = cinemaAudioTracks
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
    db
      .select(objects(f.id, f.objectId, true))
      .from(f)
      .where(isNotNull(f.objectId)),
    db
      .select(
        objects(
          cinemaVideoVariants.mediaFileId,
          cinemaVideoVariants.objectId,
          true,
        ),
      )
      .from(cinemaVideoVariants),
    db
      .select(objects(a.mediaFileId, a.objectId, false))
      .from(a)
      .where(isNotNull(a.objectId)),
    db
      .select(objects(a.mediaFileId, a.aacFallbackObjectId, false))
      .from(a)
      .where(isNotNull(a.aacFallbackObjectId)),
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

/** The object IDs of every object one media file owns, for releasing them with the file. */
export async function listMediaFileObjectIds(
  db: DbOrTx,
  mediaFileId: string,
): Promise<string[]> {
  const objects = mediaFileObjects(db)
  const rows = await db
    .select({ objectId: objects.objectId })
    .from(objects)
    .where(eq(objects.mediaFileId, uuid(mediaFileId)))
    .catch(noRowsOnBadUuid)
  return rows.map((row) => row.objectId)
}
