import {
  resolveArtSlotUpdate,
  type ArtSlot,
  type ArtSlotRetry,
} from '#/data/cinema/art.js'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSeries } from '#/db/schemas/cinema.js'
import { eq, sql } from 'drizzle-orm'

import type { UpdateSeriesArtInput, UpdateSeriesArtResult } from './types.js'

/**
 * Locks a series row and updates its stored poster or backdrop object IDs, at either backdrop size, and synced paths.
 * Returns any prior art object IDs that were replaced or cleared so the caller can release
 * them after the transaction commits, or null when the series does not exist.
 */
export async function updateSeriesArt(
  db: DbOrTx,
  seriesId: string,
  input: UpdateSeriesArtInput,
): Promise<UpdateSeriesArtResult | null> {
  const [current] = await db
    .select()
    .from(cinemaSeries)
    .where(eq(cinemaSeries.id, uuid(seriesId)))
    .for('update')
    .catch(noRowsOnBadUuid)
  if (!current) {
    return null
  }

  const poster = resolveArtSlotUpdate(
    {
      path: current.posterPath,
      syncedPath: current.posterSyncedPath,
      objectId: current.posterObjectId,
    },
    input.poster,
  )
  const backdrop = resolveArtSlotUpdate(
    {
      path: current.backdropPath,
      syncedPath: current.backdropSyncedPath,
      objectId: current.backdropObjectId,
    },
    input.backdrop,
  )
  // The full-size copy comes from the same TMDB backdrop path as the smaller one.
  const backdropFull = resolveArtSlotUpdate(
    {
      path: current.backdropPath,
      syncedPath: current.backdropFullSyncedPath,
      objectId: current.backdropFullObjectId,
    },
    input.backdropFull,
  )

  const replaced = new Set<string>()
  if (poster.replacedObjectId) {
    replaced.add(poster.replacedObjectId)
  }
  if (backdrop.replacedObjectId) {
    replaced.add(backdrop.replacedObjectId)
  }
  if (backdropFull.replacedObjectId) {
    replaced.add(backdropFull.replacedObjectId)
  }

  if (!poster.changed && !backdrop.changed && !backdropFull.changed) {
    return {
      series: current,
      applied: {
        poster: poster.applied,
        backdrop: backdrop.applied,
        backdropFull: backdropFull.applied,
      },
      replacedObjectIds: [...replaced],
    }
  }

  const [updated] = await db
    .update(cinemaSeries)
    .set({
      posterObjectId: poster.nextObjectId,
      posterSyncedPath: poster.nextSyncedPath,
      backdropObjectId: backdrop.nextObjectId,
      backdropSyncedPath: backdrop.nextSyncedPath,
      backdropFullObjectId: backdropFull.nextObjectId,
      backdropFullSyncedPath: backdropFull.nextSyncedPath,
      updatedAt: new Date(),
    })
    .where(eq(cinemaSeries.id, current.id))
    .returning()

  return {
    series: updated!,
    applied: {
      poster: poster.applied,
      backdrop: backdrop.applied,
      backdropFull: backdropFull.applied,
    },
    replacedObjectIds: [...replaced],
  }
}

/** Stores the backoff state of a series's poster or backdrop; leaves updatedAt alone, as the art itself did not change. */
export async function updateSeriesArtRetry(
  db: DbOrTx,
  seriesId: string,
  slot: ArtSlot,
  retry: ArtSlotRetry,
): Promise<void> {
  const columns = {
    poster: {
      posterFailures: retry.failures,
      posterNextTryAt: retry.nextTryAt,
      posterGaveUpPath: retry.gaveUpPath,
    },
    backdrop: {
      backdropFailures: retry.failures,
      backdropNextTryAt: retry.nextTryAt,
      backdropGaveUpPath: retry.gaveUpPath,
    },
    backdropFull: {
      backdropFullFailures: retry.failures,
      backdropFullNextTryAt: retry.nextTryAt,
      backdropFullGaveUpPath: retry.gaveUpPath,
    },
  }[slot]
  await db
    .update(cinemaSeries)
    .set({ ...columns, updatedAt: sql`${cinemaSeries.updatedAt}` })
    .where(eq(cinemaSeries.id, uuid(seriesId)))
    .catch(noRowsOnBadUuid)
}

/** Stores a series' original language, for series added before the column existed. */
export async function updateSeriesOriginalLanguage(
  db: DbOrTx,
  seriesId: string,
  originalLanguage: string,
): Promise<void> {
  await db
    .update(cinemaSeries)
    .set({ originalLanguage })
    .where(eq(cinemaSeries.id, uuid(seriesId)))
    .catch(noRowsOnBadUuid)
}
