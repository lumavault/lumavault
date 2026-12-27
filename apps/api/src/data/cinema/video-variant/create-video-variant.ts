import type { DbOrTx } from '#/db/index.js'
import { cinemaVideoVariants } from '#/db/schemas/cinema.js'
import { sql } from 'drizzle-orm'

import type { VideoVariantRow } from './types.js'

/**
 * Records a stored video fMP4 as a variant of a media file. The oldest variant counts as the
 * original, so add it before its copies. Fails with a unique violation if the object is already a
 * variant.
 */
export async function createVideoVariant(
  db: DbOrTx,
  mediaFileId: string,
  objectId: string,
): Promise<VideoVariantRow> {
  const [row] = await db
    .insert(cinemaVideoVariants)
    // The column default is the transaction's start, which variants added together would share.
    .values({ mediaFileId, objectId, createdAt: sql`clock_timestamp()` })
    .returning()
  return row!
}
