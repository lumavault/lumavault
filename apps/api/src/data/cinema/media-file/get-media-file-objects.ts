import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaAudioTracks,
  cinemaObjectLayouts,
  cinemaSubtitleTracks,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and, asc, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { unionAll, type AnyPgColumn } from 'drizzle-orm/pg-core'

import type { StoredMediaFileObject } from './types.js'

/**
 * Every Storage Gateway object a media file owns, one row each: every video variant, every
 * audio rendition with its AAC and stereo fallbacks, and every subtitle. Columns are
 * mediaFileId, objectId, and isVideo, true for the video variants. Join it to object claims to
 * size a file, so sizes and eviction count the same objects. Column aliases are unique because
 * Drizzle writes them unqualified, so a name shared with a joined table would be ambiguous.
 */
export function mediaFileObjects(db: DbOrTx) {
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
      .select(objects(a.mediaFileId, a.stereoFallbackObjectId, false))
      .from(a)
      .where(isNotNull(a.stereoFallbackObjectId)),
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

/**
 * Every object one media file owns with its claimed size, which eviction sizes the file by, or
 * null once released. Video variants come first, oldest first, so the original leads, then each
 * audio track followed by its AAC and then its stereo fallback, then subtitles. Empty for a
 * missing file or a bad ID.
 */
export async function listStoredMediaFileObjects(
  db: DbOrTx,
  mediaFileId: string,
): Promise<StoredMediaFileObject[]> {
  const objects = mediaFileObjects(db)
  const v = cinemaVideoVariants
  const a = cinemaAudioTracks
  const s = cinemaSubtitleTracks
  const isAacFallback = sql<boolean>`${a.aacFallbackObjectId} is not distinct from ${objects.objectId}`
  const isStereoFallback = sql<boolean>`${a.stereoFallbackObjectId} is not distinct from ${objects.objectId}`
  return db
    .select({
      sizeBytes: iamObjectClaims.bytes,
      variant: { id: v.id },
      // Drizzle reads a joined group as null when its first column is, so each leads with its ID.
      audio: {
        id: a.id,
        language: a.language,
        label: a.label,
        codec: a.codec,
        channels: a.channels,
      },
      isAacFallback,
      isStereoFallback,
      subtitle: {
        id: s.id,
        language: s.language,
        label: s.label,
        isForced: s.isForced,
      },
      layout: {
        codec: cinemaObjectLayouts.codec,
        width: cinemaObjectLayouts.width,
        height: cinemaObjectLayouts.height,
      },
    })
    .from(objects)
    .leftJoin(
      iamObjectClaims,
      and(
        eq(iamObjectClaims.objectId, objects.objectId),
        isNull(iamObjectClaims.releasedAt),
      ),
    )
    .leftJoin(v, eq(v.objectId, objects.objectId))
    .leftJoin(
      a,
      or(
        eq(a.objectId, objects.objectId),
        eq(a.aacFallbackObjectId, objects.objectId),
        eq(a.stereoFallbackObjectId, objects.objectId),
      ),
    )
    .leftJoin(s, eq(s.objectId, objects.objectId))
    .leftJoin(
      cinemaObjectLayouts,
      eq(cinemaObjectLayouts.objectId, objects.objectId),
    )
    .where(eq(objects.mediaFileId, uuid(mediaFileId)))
    .orderBy(
      desc(objects.isVideo),
      asc(v.createdAt),
      asc(v.id),
      asc(a.streamIndex),
      asc(isStereoFallback),
      asc(isAacFallback),
      asc(s.addedAt),
      asc(s.id),
    )
    .catch(noRowsOnBadUuid)
}
