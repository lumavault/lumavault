import type { DbOrTx } from '#/db/index.js'
import { cinemaPendingReleases } from '#/db/schemas/cinema/quality.js'
import { asc, lte } from 'drizzle-orm'

/** Object IDs of replaced copies whose release time has come, oldest first. */
export async function getDuePendingReleaseObjectIds(
  db: DbOrTx,
  now: Date,
  limit: number,
): Promise<string[]> {
  const t = cinemaPendingReleases
  const rows = await db
    .select({ objectId: t.objectId })
    .from(t)
    .where(lte(t.releaseAt, now))
    .orderBy(asc(t.releaseAt), asc(t.objectId))
    .limit(limit)
  return rows.map((r) => r.objectId)
}
