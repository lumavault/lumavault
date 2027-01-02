import type { DbOrTx } from '#/db/index.js'
import { cinemaAudioTracks, cinemaMediaFiles } from '#/db/schemas/cinema.js'
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from 'drizzle-orm'

import type { StereoFallbackCounts, WaitingAudioTrack } from './types.js'

/** True for a stored surround track with no stereo fallback and no mark that none can be made. */
export function waitsForStereoFallback(): SQL | undefined {
  return and(
    gt(cinemaAudioTracks.channels, 2),
    isNotNull(cinemaAudioTracks.objectId),
    isNull(cinemaAudioTracks.stereoFallbackObjectId),
    eq(cinemaAudioTracks.stereoFallbackFailed, false),
  )
}

/**
 * The tracks waiting for a stereo fallback in the most recently added file that has any, default
 * tracks first and then by stream index. Empty when no track waits.
 */
export async function getNextStereoFallbackTracks(
  db: DbOrTx,
): Promise<WaitingAudioTrack[]> {
  const nextFile = db
    .select({ id: cinemaMediaFiles.id })
    .from(cinemaMediaFiles)
    .innerJoin(
      cinemaAudioTracks,
      eq(cinemaAudioTracks.mediaFileId, cinemaMediaFiles.id),
    )
    .where(waitsForStereoFallback())
    .orderBy(desc(cinemaMediaFiles.addedAt), asc(cinemaMediaFiles.id))
    .limit(1)
  const rows = await db
    .select({ id: cinemaAudioTracks.id, objectId: cinemaAudioTracks.objectId })
    .from(cinemaAudioTracks)
    .where(
      and(
        inArray(cinemaAudioTracks.mediaFileId, nextFile),
        waitsForStereoFallback(),
      ),
    )
    .orderBy(
      desc(cinemaAudioTracks.isDefault),
      asc(cinemaAudioTracks.streamIndex),
    )
  return rows.flatMap(({ id, objectId }) =>
    objectId ? [{ id, objectId }] : [],
  )
}

/** Counts the library's surround tracks that wait for a stereo fallback or can never get one. */
export async function getStereoFallbackCounts(
  db: DbOrTx,
): Promise<StereoFallbackCounts> {
  const [counts] = await db
    .select({
      waiting: sql<number>`count(*) filter (where ${waitsForStereoFallback()})::int`,
      failed: sql<number>`count(*) filter (where ${cinemaAudioTracks.stereoFallbackFailed})::int`,
    })
    .from(cinemaAudioTracks)
  return counts!
}

/** Whether a track exists and waits for a stereo fallback. */
export async function isWaitingForStereoFallback(
  db: DbOrTx,
  audioTrackId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: cinemaAudioTracks.id })
    .from(cinemaAudioTracks)
    .where(
      and(eq(cinemaAudioTracks.id, audioTrackId), waitsForStereoFallback()),
    )
  return rows.length > 0
}
