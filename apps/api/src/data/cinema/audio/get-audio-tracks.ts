import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaAudioTracks } from '#/db/schemas/cinema.js'
import { asc, desc, eq, or } from 'drizzle-orm'

import type { AudioTrackRow } from './types.js'

/** Lists audio tracks for one media file, ordered with default tracks first, then by stream index. */
export async function listAudioTracksByMediaFileId(
  db: DbOrTx,
  mediaFileId: string,
): Promise<AudioTrackRow[]> {
  return db
    .select()
    .from(cinemaAudioTracks)
    .where(eq(cinemaAudioTracks.mediaFileId, uuid(mediaFileId)))
    .orderBy(desc(cinemaAudioTracks.isDefault), asc(cinemaAudioTracks.streamIndex))
    .catch(noRowsOnBadUuid)
}

/** An audio track row by its rendition or AAC fallback object ID, or null when unattached. */
export async function getAudioTrackByObjectId(
  db: DbOrTx,
  objectId: string,
): Promise<AudioTrackRow | null> {
  const [row] = await db
    .select()
    .from(cinemaAudioTracks)
    .where(
      or(
        eq(cinemaAudioTracks.objectId, objectId),
        eq(cinemaAudioTracks.aacFallbackObjectId, objectId),
      ),
    )
  return row ?? null
}
