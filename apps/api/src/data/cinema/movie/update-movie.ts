import {
  resolveArtSlotUpdate,
  type ArtSlot,
  type ArtSlotRetry,
} from '#/data/cinema/art.js'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaMovies } from '#/db/schemas/cinema.js'
import { eq, sql } from 'drizzle-orm'

import type { UpdateMovieArtInput, UpdateMovieArtResult } from './types.js'

/**
 * Locks a movie row and updates its stored poster or backdrop object IDs, at either backdrop size, and synced paths.
 * Returns any prior art object IDs that were replaced or cleared so the caller can release
 * them after the transaction commits, or null when the movie does not exist.
 */
export async function updateMovieArt(
  db: DbOrTx,
  movieId: string,
  input: UpdateMovieArtInput,
): Promise<UpdateMovieArtResult | null> {
  const [current] = await db
    .select()
    .from(cinemaMovies)
    .where(eq(cinemaMovies.id, uuid(movieId)))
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
      movie: current,
      applied: {
        poster: poster.applied,
        backdrop: backdrop.applied,
        backdropFull: backdropFull.applied,
      },
      replacedObjectIds: [...replaced],
    }
  }

  const [updated] = await db
    .update(cinemaMovies)
    .set({
      posterObjectId: poster.nextObjectId,
      posterSyncedPath: poster.nextSyncedPath,
      backdropObjectId: backdrop.nextObjectId,
      backdropSyncedPath: backdrop.nextSyncedPath,
      backdropFullObjectId: backdropFull.nextObjectId,
      backdropFullSyncedPath: backdropFull.nextSyncedPath,
      updatedAt: new Date(),
    })
    .where(eq(cinemaMovies.id, current.id))
    .returning()

  return {
    movie: updated!,
    applied: {
      poster: poster.applied,
      backdrop: backdrop.applied,
      backdropFull: backdropFull.applied,
    },
    replacedObjectIds: [...replaced],
  }
}

/** Stores the backoff state of a movie's poster or backdrop; leaves updatedAt alone, as the art itself did not change. */
export async function updateMovieArtRetry(
  db: DbOrTx,
  movieId: string,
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
    .update(cinemaMovies)
    .set({ ...columns, updatedAt: sql`${cinemaMovies.updatedAt}` })
    .where(eq(cinemaMovies.id, uuid(movieId)))
    .catch(noRowsOnBadUuid)
}

/** Stores a movie's original language, for movies added before the column existed. */
export async function updateMovieOriginalLanguage(
  db: DbOrTx,
  movieId: string,
  originalLanguage: string,
): Promise<void> {
  await db
    .update(cinemaMovies)
    .set({ originalLanguage })
    .where(eq(cinemaMovies.id, uuid(movieId)))
    .catch(noRowsOnBadUuid)
}
