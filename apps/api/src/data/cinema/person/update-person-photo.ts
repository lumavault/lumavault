import {
  resolveArtSlotUpdate,
  type ArtSlotRetry,
  type ArtSlotUpdate,
} from '#/data/cinema/art.js'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import { eq, sql } from 'drizzle-orm'

import type { UpdatePersonPhotoResult } from './types.js'

/**
 * Locks a person row and updates its stored photo object ID and synced path.
 * Returns any prior photo object ID that was replaced or cleared so the caller can release
 * it after the transaction commits, or null when the person does not exist.
 */
export async function updatePersonPhoto(
  db: DbOrTx,
  personId: string,
  photo: ArtSlotUpdate,
): Promise<UpdatePersonPhotoResult | null> {
  const [current] = await db
    .select()
    .from(cinemaPeople)
    .where(eq(cinemaPeople.id, uuid(personId)))
    .for('update')
    .catch(noRowsOnBadUuid)
  if (!current) {
    return null
  }

  const slot = resolveArtSlotUpdate(
    {
      path: current.photoPath,
      syncedPath: current.photoSyncedPath,
      objectId: current.photoObjectId,
    },
    photo,
  )
  const replacedObjectIds = slot.replacedObjectId ? [slot.replacedObjectId] : []

  if (!slot.changed) {
    return { person: current, applied: slot.applied, replacedObjectIds }
  }

  const [updated] = await db
    .update(cinemaPeople)
    .set({
      photoObjectId: slot.nextObjectId,
      photoSyncedPath: slot.nextSyncedPath,
      updatedAt: new Date(),
    })
    .where(eq(cinemaPeople.id, current.id))
    .returning()

  return { person: updated!, applied: slot.applied, replacedObjectIds }
}

/** Stores the backoff state of a person's photo; leaves updatedAt alone, as the photo itself did not change. */
export async function updatePersonPhotoRetry(
  db: DbOrTx,
  personId: string,
  retry: ArtSlotRetry,
): Promise<void> {
  await db
    .update(cinemaPeople)
    .set({
      photoFailures: retry.failures,
      photoNextTryAt: retry.nextTryAt,
      photoGaveUpPath: retry.gaveUpPath,
      updatedAt: sql`${cinemaPeople.updatedAt}`,
    })
    .where(eq(cinemaPeople.id, uuid(personId)))
    .catch(noRowsOnBadUuid)
}
