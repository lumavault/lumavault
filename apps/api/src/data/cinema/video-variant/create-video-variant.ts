import type { DbOrTx } from '#/db/index.js'
import { cinemaVideoVariants } from '#/db/schemas/cinema.js'

import type { VideoVariantRow } from './types.js'

/** Records a stored video fMP4 as a variant of a media file. Fails with a unique violation if the object is already a variant. */
export async function createVideoVariant(
  db: DbOrTx,
  mediaFileId: string,
  objectId: string,
): Promise<VideoVariantRow> {
  const [row] = await db
    .insert(cinemaVideoVariants)
    .values({ mediaFileId, objectId })
    .returning()
  return row!
}
