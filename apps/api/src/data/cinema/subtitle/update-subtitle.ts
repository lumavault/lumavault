import type { DbOrTx } from '#/db/index.js'
import { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'
import { and, eq } from 'drizzle-orm'

/**
 * Moves every hand-added subtitle track of one media file to another, keeping each track's
 * object. Run before the old file is deleted, since deleting it cascades its tracks.
 */
export async function moveManualSubtitleTracks(
  db: DbOrTx,
  fromMediaFileId: string,
  toMediaFileId: string,
): Promise<void> {
  const t = cinemaSubtitleTracks
  await db
    .update(t)
    .set({ mediaFileId: toMediaFileId })
    .where(and(eq(t.mediaFileId, fromMediaFileId), eq(t.source, 'manual')))
}
