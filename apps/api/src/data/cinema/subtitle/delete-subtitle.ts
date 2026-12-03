import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'
import { eq } from 'drizzle-orm'

import type { SubtitleTrackRow } from './types.js'

/** Deletes one subtitle track row by ID and returns it, or null when missing or not a UUID. */
export async function deleteSubtitleTrack(
  db: DbOrTx,
  subtitleTrackId: string,
): Promise<SubtitleTrackRow | null> {
  const [row] = await db
    .delete(cinemaSubtitleTracks)
    .where(eq(cinemaSubtitleTracks.id, uuid(subtitleTrackId)))
    .returning()
    .catch(noRowsOnBadUuid)
  return row ?? null
}
