import type { DbOrTx } from '#/db/index.js'
import { cinemaPendingReleases } from '#/db/schemas/cinema/quality.js'
import { eq } from 'drizzle-orm'

/** Drops a pending release once its object has been released. */
export async function deletePendingRelease(
  db: DbOrTx,
  objectId: string,
): Promise<void> {
  await db
    .delete(cinemaPendingReleases)
    .where(eq(cinemaPendingReleases.objectId, objectId))
}
