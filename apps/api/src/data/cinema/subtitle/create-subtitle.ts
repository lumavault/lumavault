import type { DbOrTx } from '#/db/index.js'
import { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'

import type { NewSubtitleTrack, SubtitleTrackRow } from './types.js'

/** Inserts one subtitle track row attached to a media file and returns it. */
export async function createSubtitleTrack(
  db: DbOrTx,
  input: NewSubtitleTrack,
): Promise<SubtitleTrackRow> {
  const [row] = await db
    .insert(cinemaSubtitleTracks)
    .values({
      mediaFileId: input.mediaFileId,
      objectId: input.objectId,
      language: input.language,
      label: input.label,
      isDefault: input.isDefault,
      isForced: input.isForced,
      source: input.source,
    })
    .returning()
  return row!
}
