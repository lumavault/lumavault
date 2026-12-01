import type { DbOrTx } from '#/db/index.js'
import { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'

import type { NewSubtitleTrack, SubtitleTrackRow } from './types.js'

/** Records subtitle tracks for a media file. An empty list inserts nothing. */
export async function createSubtitleTracks(
  db: DbOrTx,
  tracks: NewSubtitleTrack[],
): Promise<SubtitleTrackRow[]> {
  if (tracks.length === 0) {
    return []
  }
  return db.insert(cinemaSubtitleTracks).values(tracks).returning()
}
