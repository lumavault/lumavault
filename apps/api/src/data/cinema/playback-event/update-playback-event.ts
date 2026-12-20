import type { DbOrTx } from '#/db/index.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'
import { eq } from 'drizzle-orm'

/**
 * Points every playback event of one media file at another, so eviction still sees a title's
 * plays after its file is replaced. Deleting the old file would otherwise null them out.
 */
export async function movePlaybackEvents(
  db: DbOrTx,
  fromMediaFileId: string,
  toMediaFileId: string,
): Promise<void> {
  await db
    .update(cinemaPlaybackEvents)
    .set({ mediaFileId: toMediaFileId })
    .where(eq(cinemaPlaybackEvents.mediaFileId, fromMediaFileId))
}
