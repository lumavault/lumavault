import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaVideoVariants } from '#/db/schemas/cinema.js'
import { asc, eq } from 'drizzle-orm'

import type { VideoVariantRow } from './types.js'

/** One video variant by its Storage Gateway object ID, or null when missing. */
export async function getVideoVariantByObjectId(
  db: DbOrTx,
  objectId: string,
): Promise<VideoVariantRow | null> {
  const [row] = await db
    .select()
    .from(cinemaVideoVariants)
    .where(eq(cinemaVideoVariants.objectId, objectId))
  return row ?? null
}

/** Every video variant of a media file, oldest first: the original, then its quality copies. */
export async function listVideoVariantsByMediaFileId(
  db: DbOrTx,
  mediaFileId: string,
): Promise<VideoVariantRow[]> {
  return db
    .select()
    .from(cinemaVideoVariants)
    .where(eq(cinemaVideoVariants.mediaFileId, uuid(mediaFileId)))
    .orderBy(asc(cinemaVideoVariants.createdAt), asc(cinemaVideoVariants.id))
    .catch(noRowsOnBadUuid)
}

/** The oldest video variant of a media file, its original, or null when it has none. */
export async function getFirstVideoVariant(
  db: DbOrTx,
  mediaFileId: string,
): Promise<VideoVariantRow | null> {
  const [row] = await db
    .select()
    .from(cinemaVideoVariants)
    .where(eq(cinemaVideoVariants.mediaFileId, uuid(mediaFileId)))
    .orderBy(asc(cinemaVideoVariants.createdAt), asc(cinemaVideoVariants.id))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ?? null
}
