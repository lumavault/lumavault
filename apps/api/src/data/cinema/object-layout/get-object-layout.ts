import type { DbOrTx } from '#/db/index.js'
import {
  cinemaAudioTracks,
  cinemaObjectLayouts,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { union } from 'drizzle-orm/pg-core'

import type { ObjectLayout } from './types.js'

/** The saved layouts of the given objects, keyed by object ID. Objects with none are left out. */
export async function listObjectLayouts(
  db: DbOrTx,
  objectIds: readonly string[],
): Promise<Map<string, ObjectLayout>> {
  if (objectIds.length === 0) {
    return new Map()
  }
  const rows = await db
    .select()
    .from(cinemaObjectLayouts)
    .where(inArray(cinemaObjectLayouts.objectId, [...objectIds]))
  return new Map(
    rows.map((row) => [
      row.objectId,
      {
        sizeBytes: row.sizeBytes,
        initLength: row.initLength,
        codec: row.codec,
        width: row.width,
        height: row.height,
        videoRange: row.videoRange,
        frameRate: row.frameRate,
        atmos: row.atmos,
        fragments: row.fragments.map(
          ([offset, length, durationSeconds, iframeLength]) => ({
            offset,
            length,
            durationSeconds,
            iframeLength,
          }),
        ),
      },
    ]),
  )
}

/**
 * Up to limit actively claimed video variant, audio track, AAC fallback and stereo fallback
 * objects that have no saved layout yet, newest first, so objects that keep failing never hold
 * back a new finish.
 */
export async function listObjectsWithoutLayout(
  db: DbOrTx,
  limit: number,
): Promise<string[]> {
  const objects = union(
    db
      .select({ objectId: cinemaVideoVariants.objectId })
      .from(cinemaVideoVariants),
    db
      .select({ objectId: sql<string>`${cinemaAudioTracks.objectId}` })
      .from(cinemaAudioTracks)
      .where(isNotNull(cinemaAudioTracks.objectId)),
    db
      .select({
        objectId: sql<string>`${cinemaAudioTracks.aacFallbackObjectId}`,
      })
      .from(cinemaAudioTracks)
      .where(isNotNull(cinemaAudioTracks.aacFallbackObjectId)),
    db
      .select({
        objectId: sql<string>`${cinemaAudioTracks.stereoFallbackObjectId}`,
      })
      .from(cinemaAudioTracks)
      .where(isNotNull(cinemaAudioTracks.stereoFallbackObjectId)),
  ).as('objects')
  const rows = await db
    .select({ objectId: objects.objectId })
    .from(objects)
    .innerJoin(iamObjectClaims, eq(iamObjectClaims.objectId, objects.objectId))
    .leftJoin(
      cinemaObjectLayouts,
      eq(cinemaObjectLayouts.objectId, objects.objectId),
    )
    .where(
      and(
        isNull(cinemaObjectLayouts.objectId),
        isNull(iamObjectClaims.releasedAt),
      ),
    )
    .orderBy(desc(iamObjectClaims.claimedAt), objects.objectId)
    .limit(limit)
  return rows.map((row) => row.objectId)
}
