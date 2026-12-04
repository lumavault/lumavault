import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaAudioTracks } from '#/db/schemas/cinema.js'
import { and, asc, desc, eq, inArray, isNotNull } from 'drizzle-orm'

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
    .orderBy(
      desc(cinemaAudioTracks.isDefault),
      asc(cinemaAudioTracks.streamIndex),
    )
    .catch(noRowsOnBadUuid)
}

/** An audio track row by its Storage Gateway rendition object ID, or null when unattached. */
export async function getAudioTrackByObjectId(
  db: DbOrTx,
  objectId: string,
): Promise<AudioTrackRow | null> {
  const [row] = await db
    .select()
    .from(cinemaAudioTracks)
    .where(eq(cinemaAudioTracks.objectId, objectId))
  return row ?? null
}

/** Collects non-null audio rendition object IDs for the given media file IDs. */
export async function listAudioTrackObjectIdsByMediaFileIds(
  db: DbOrTx,
  mediaFileIds: readonly string[],
): Promise<string[]> {
  if (mediaFileIds.length === 0) {
    return []
  }
  const rows = await db
    .select({ objectId: cinemaAudioTracks.objectId })
    .from(cinemaAudioTracks)
    .where(
      and(
        inArray(cinemaAudioTracks.mediaFileId, mediaFileIds),
        isNotNull(cinemaAudioTracks.objectId),
      ),
    )
    .catch(noRowsOnBadUuid)
  return rows.flatMap((row) => (row.objectId ? [row.objectId] : []))
}
