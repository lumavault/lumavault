import { uuid } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaAudioTracks } from '#/db/schemas/cinema.js'
import { eq } from 'drizzle-orm'

import { createAudioTracks } from './create-audio-tracks.js'
import type { AudioTrackRow, NewAudioTrack } from './types.js'

/** Replaces all audio track rows for a media file inside the caller's transaction. */
export async function replaceAudioTracks(
  db: DbOrTx,
  mediaFileId: string,
  tracks: readonly NewAudioTrack[],
): Promise<AudioTrackRow[]> {
  await db
    .delete(cinemaAudioTracks)
    .where(eq(cinemaAudioTracks.mediaFileId, uuid(mediaFileId)))
  return createAudioTracks(db, mediaFileId, tracks)
}
