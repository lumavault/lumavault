import { and, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm'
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

/** A movie or series art slot, with its own stored object and backoff state. */
export type ArtSlot = 'poster' | 'backdrop' | 'backdropFull'

/** Backoff state for one art slot whose copies keep failing. */
export interface ArtSlotRetry {
  failures: number
  nextTryAt: Date | null
  /** The TMDB path the art worker stopped trying after repeated 404s or one image too large to store. */
  gaveUpPath: string | null
}

/** A slot with no failures to wait out. */
export const NO_ART_RETRY: ArtSlotRetry = {
  failures: 0,
  nextTryAt: null,
  gaveUpPath: null,
}

/**
 * Matches art slots the worker may work on now: clearing is always due, while copying waits
 * out the slot's backoff and skips a path the worker gave up on.
 */
export function artSlotDue(
  path: AnyPgColumn,
  nextTryAt: AnyPgColumn,
  gaveUpPath: AnyPgColumn,
  now: Date,
): SQL {
  return or(
    isNull(path),
    and(
      or(isNull(nextTryAt), lte(nextTryAt, now)),
      sql`${gaveUpPath} is distinct from ${path}`,
    ),
  )!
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
