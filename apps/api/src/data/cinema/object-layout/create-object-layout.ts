import type { DbOrTx } from '#/db/index.js'
import { cinemaObjectLayouts } from '#/db/schemas/cinema.js'

import type { ObjectLayout } from './types.js'

/** Saves an object's layout. A layout already saved for it is kept, since objects never change. */
export async function createObjectLayout(
  db: DbOrTx,
  objectId: string,
  layout: ObjectLayout,
): Promise<void> {
  await db
    .insert(cinemaObjectLayouts)
    .values({
      objectId,
      sizeBytes: layout.sizeBytes,
      initLength: layout.initLength,
      codec: layout.codec,
      width: layout.width,
      height: layout.height,
      videoRange: layout.videoRange,
      frameRate: layout.frameRate,
      atmos: layout.atmos,
      fragments: layout.fragments.map((f) => [
        f.offset,
        f.length,
        f.durationSeconds,
        f.iframeLength,
      ]),
    })
    .onConflictDoNothing()
}
