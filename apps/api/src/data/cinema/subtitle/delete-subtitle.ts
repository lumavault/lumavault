import type { DbOrTx } from '#/db/index.js'
import { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'
import { inArray } from 'drizzle-orm'

import type { SubtitleTrackRow } from './types.js'

/** Deletes the subtitle track rows with these IDs and returns the ones that existed. */
export async function deleteSubtitleTracks(
  db: DbOrTx,
  subtitleTrackIds: string[],
): Promise<SubtitleTrackRow[]> {
  if (subtitleTrackIds.length === 0) {
    return []
  }
  return db
    .delete(cinemaSubtitleTracks)
    .where(inArray(cinemaSubtitleTracks.id, subtitleTrackIds))
    .returning()
}
