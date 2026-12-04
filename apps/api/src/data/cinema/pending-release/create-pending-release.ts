import type { DbOrTx } from '#/db/index.js'
import { cinemaPendingReleases } from '#/db/schemas/cinema/quality.js'

/** Holds the given objects until releaseAt. An object already held keeps its earlier time. */
export async function createPendingReleases(
  db: DbOrTx,
  objectIds: string[],
  releaseAt: Date,
): Promise<void> {
  if (objectIds.length === 0) {
    return
  }
  await db
    .insert(cinemaPendingReleases)
    .values(objectIds.map((objectId) => ({ objectId, releaseAt })))
    .onConflictDoNothing()
}
