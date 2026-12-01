import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'
import { asc, eq } from 'drizzle-orm'

import type { SubtitleTrackRow } from './types.js'

/** A media file's subtitle tracks in track order, or none when the ID is not a UUID. */
export async function getSubtitleTracksByMediaFileId(
  db: DbOrTx,
  mediaFileId: string,
): Promise<SubtitleTrackRow[]> {
  return db
    .select()
    .from(cinemaSubtitleTracks)
    .where(eq(cinemaSubtitleTracks.mediaFileId, uuid(mediaFileId)))
    .orderBy(asc(cinemaSubtitleTracks.position))
    .catch(noRowsOnBadUuid)
}
