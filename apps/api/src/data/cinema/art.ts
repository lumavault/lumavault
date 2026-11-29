import { and, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

/**
 * Desired state for one stored art slot on a movie, series, or episode.
 * When expectedPath is provided, the update applies only if the row's current TMDB path
 * still matches, preventing a slow download from overwriting a newer metadata match.
 */
export interface ArtSlotUpdate {
  expectedPath?: string | null
  objectId: string | null
  syncedPath: string | null
}

/**
 * Matches rows whose art slot needs copying, replacing, or clearing:
 * either a TMDB path has no active claim or differs from the synced path,
 * or the TMDB path was cleared while a stored object or synced path remains.
 */
export function artSlotNeedsSync(
  path: AnyPgColumn,
  syncedPath: AnyPgColumn,
  objectId: AnyPgColumn,
  activeClaimObjectId: AnyPgColumn,
): SQL {
  return or(
    and(
      isNotNull(path),
      or(
        isNull(activeClaimObjectId),
        sql`${syncedPath} is distinct from ${path}`,
      ),
    ),
    and(isNull(path), or(isNotNull(objectId), isNotNull(syncedPath))),
  )!
}

/** Evaluates one art slot update against the locked row's current columns. */
export function resolveArtSlotUpdate(
  current: {
    path: string | null
    syncedPath: string | null
    objectId: string | null
  },
  update: ArtSlotUpdate | undefined,
): {
  applied: boolean
  changed: boolean
  nextObjectId: string | null
  nextSyncedPath: string | null
  replacedObjectId: string | null
} {
  if (!update) {
    return {
      applied: false,
      changed: false,
      nextObjectId: current.objectId,
      nextSyncedPath: current.syncedPath,
      replacedObjectId: null,
    }
  }
  if (
    update.expectedPath !== undefined &&
    current.path !== update.expectedPath
  ) {
    return {
      applied: false,
      changed: false,
      nextObjectId: current.objectId,
      nextSyncedPath: current.syncedPath,
      replacedObjectId: null,
    }
  }
  const changed =
    current.objectId !== update.objectId ||
    current.syncedPath !== update.syncedPath
  const replacedObjectId =
    current.objectId !== null && current.objectId !== update.objectId
      ? current.objectId
      : null
  return {
    applied: true,
    changed,
    nextObjectId: update.objectId,
    nextSyncedPath: update.syncedPath,
    replacedObjectId,
  }
}
