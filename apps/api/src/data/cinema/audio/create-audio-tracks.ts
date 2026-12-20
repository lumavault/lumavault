import type { DbOrTx } from '#/db/index.js'
import { cinemaAudioTracks } from '#/db/schemas/cinema.js'

import type { AudioTrackRow, NewAudioTrack } from './types.js'

/** Inserts audio track rows for a media file and returns the created rows. */
export async function createAudioTracks(
  db: DbOrTx,
  mediaFileId: string,
  tracks: readonly NewAudioTrack[],
): Promise<AudioTrackRow[]> {
  if (tracks.length === 0) {
    return []
  }
  return db
    .insert(cinemaAudioTracks)
    .values(
      tracks.map((track) => ({
        mediaFileId,
        streamIndex: track.streamIndex,
        language: track.language ?? null,
        label: track.label ?? '',
        codec: track.codec ?? '',
        channels: track.channels ?? 2,
        isDefault: track.isDefault ?? false,
        objectId: track.objectId ?? null,
        aacFallbackObjectId: track.aacFallbackObjectId ?? null,
      })),
    )
    .returning()
}
