import type { DbOrTx } from '#/db/index.js'
import { cinemaObjectLayouts } from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and, eq, exists, isNotNull } from 'drizzle-orm'

/**
 * Deletes the layouts of released objects. Claims are marked released rather than deleted, so
 * the cascade never removes these rows. Returns how many it deleted.
 */
export async function deleteReleasedObjectLayouts(db: DbOrTx): Promise<number> {
  const deleted = await db
    .delete(cinemaObjectLayouts)
    .where(
      exists(
        db
          .select({ objectId: iamObjectClaims.objectId })
          .from(iamObjectClaims)
          .where(
            and(
              eq(iamObjectClaims.objectId, cinemaObjectLayouts.objectId),
              isNotNull(iamObjectClaims.releasedAt),
            ),
          ),
      ),
    )
    .returning({ objectId: cinemaObjectLayouts.objectId })
  return deleted.length
}
