import { resolveArtSlotUpdate, type ArtSlotRetry } from '#/data/cinema/art.js'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaEpisodes } from '#/db/schemas/cinema.js'
import { eq, sql } from 'drizzle-orm'

import type { UpdateEpisodeArtInput, UpdateEpisodeArtResult } from './types.js'

/**
 * Locks an episode row and updates its stored still object ID and synced path.
 * Returns any prior still object ID that was replaced or cleared so the caller can release
 * it after the transaction commits, or null when the episode does not exist.
 */
export async function updateEpisodeArt(
  db: DbOrTx,
  episodeId: string,
  input: UpdateEpisodeArtInput,
): Promise<UpdateEpisodeArtResult | null> {
  const [current] = await db
    .select()
    .from(cinemaEpisodes)
    .where(eq(cinemaEpisodes.id, uuid(episodeId)))
    .for('update')
    .catch(noRowsOnBadUuid)
  if (!current) {
    return null
  }

  const still = resolveArtSlotUpdate(
    {
      path: current.stillPath,
      syncedPath: current.stillSyncedPath,
      objectId: current.stillObjectId,
    },
    input.still,
  )

  const replacedObjectIds = still.replacedObjectId
    ? [still.replacedObjectId]
    : []

  if (!still.changed) {
    return {
      episode: current,
      applied: { still: still.applied },
      replacedObjectIds,
    }
  }

  const [updated] = await db
    .update(cinemaEpisodes)
    .set({
      stillObjectId: still.nextObjectId,
      stillSyncedPath: still.nextSyncedPath,
      updatedAt: new Date(),
    })
    .where(eq(cinemaEpisodes.id, current.id))
    .returning()

  return {
    episode: updated!,
    applied: { still: still.applied },
    replacedObjectIds,
  }
}

/** Stores the backoff state of an episode's still; leaves updatedAt alone, as the art itself did not change. */
export async function updateEpisodeArtRetry(
  db: DbOrTx,
  episodeId: string,
  retry: ArtSlotRetry,
): Promise<void> {
  await db
    .update(cinemaEpisodes)
    .set({
      stillFailures: retry.failures,
      stillNextTryAt: retry.nextTryAt,
      stillGaveUpPath: retry.gaveUpPath,
      updatedAt: sql`${cinemaEpisodes.updatedAt}`,
    })
    .where(eq(cinemaEpisodes.id, uuid(episodeId)))
    .catch(noRowsOnBadUuid)
}
