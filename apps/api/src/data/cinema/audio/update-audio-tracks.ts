import { uuid } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaAudioTracks } from '#/db/schemas/cinema.js'
import { and, eq, inArray } from 'drizzle-orm'

import { createAudioTracks } from './create-audio-tracks.js'
import type { AudioTrackRow, NewAudioTrack } from './types.js'

/**
 * Replaces a media file's audio tracks inside the caller's transaction, keeping row IDs stable
 * for stream indices that stay so open HLS sessions can keep switching tracks.
 */
export async function replaceAudioTracks(
  db: DbOrTx,
  mediaFileId: string,
  tracks: readonly NewAudioTrack[],
): Promise<AudioTrackRow[]> {
  const existing = await db
    .select({
      id: cinemaAudioTracks.id,
      streamIndex: cinemaAudioTracks.streamIndex,
    })
    .from(cinemaAudioTracks)
    .where(eq(cinemaAudioTracks.mediaFileId, uuid(mediaFileId)))
  const idByStreamIndex = new Map(
    existing.map((row) => [row.streamIndex, row.id]),
  )
  const kept = new Set(tracks.map((track) => track.streamIndex))
  const removedIds = existing
    .filter((row) => !kept.has(row.streamIndex))
    .map((row) => row.id)

  if (removedIds.length > 0) {
    await db
      .delete(cinemaAudioTracks)
      .where(inArray(cinemaAudioTracks.id, removedIds))
  }
  // Clear object IDs first so tracks that trade rendition objects do not trip the unique constraint.
  await db
    .update(cinemaAudioTracks)
    .set({ objectId: null })
    .where(eq(cinemaAudioTracks.mediaFileId, uuid(mediaFileId)))

  const inserts: NewAudioTrack[] = []
  for (const track of tracks) {
    const id = idByStreamIndex.get(track.streamIndex)
    if (!id) {
      inserts.push(track)
      continue
    }
    await db
      .update(cinemaAudioTracks)
      .set({
        language: track.language ?? null,
        label: track.label ?? '',
        codec: track.codec ?? '',
        channels: track.channels ?? 2,
        isDefault: track.isDefault ?? false,
        objectId: track.objectId ?? null,
      })
      .where(
        and(
          eq(cinemaAudioTracks.id, id),
          eq(cinemaAudioTracks.mediaFileId, uuid(mediaFileId)),
        ),
      )
  }
  await createAudioTracks(db, mediaFileId, inserts)

  return db
    .select()
    .from(cinemaAudioTracks)
    .where(eq(cinemaAudioTracks.mediaFileId, uuid(mediaFileId)))
}
