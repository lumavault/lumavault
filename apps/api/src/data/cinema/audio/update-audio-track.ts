import type { DbOrTx } from '#/db/index.js'
import { cinemaAudioTracks } from '#/db/schemas/cinema.js'
import { and, eq } from 'drizzle-orm'

import { waitsForStereoFallback } from './get-stereo-fallback-tracks.js'

/**
 * Gives a track its stereo fallback, whose object must be claimed already. Returns false, and
 * changes nothing, when the track is gone or does not wait for one.
 */
export async function setStereoFallback(
  db: DbOrTx,
  audioTrackId: string,
  objectId: string,
): Promise<boolean> {
  const rows = await db
    .update(cinemaAudioTracks)
    .set({ stereoFallbackObjectId: objectId })
    .where(
      and(eq(cinemaAudioTracks.id, audioTrackId), waitsForStereoFallback()),
    )
    .returning({ id: cinemaAudioTracks.id })
  return rows.length > 0
}

/**
 * Marks a track as one no stereo fallback can be made for. Returns false, and changes nothing,
 * when the track is gone or does not wait for one.
 */
export async function setStereoFallbackFailed(
  db: DbOrTx,
  audioTrackId: string,
): Promise<boolean> {
  const rows = await db
    .update(cinemaAudioTracks)
    .set({ stereoFallbackFailed: true })
    .where(
      and(eq(cinemaAudioTracks.id, audioTrackId), waitsForStereoFallback()),
    )
    .returning({ id: cinemaAudioTracks.id })
  return rows.length > 0
}
