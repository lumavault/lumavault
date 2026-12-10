import type { DbOrTx } from '#/db/index.js'
import { iamWorkerRuns } from '#/db/schemas/iam.js'
import { and, eq, lt } from 'drizzle-orm'

/** Deletes one worker's runs that started before the cutoff and returns how many went. */
export async function deleteWorkerRunsBefore(
  db: DbOrTx,
  workerId: string,
  before: Date,
): Promise<number> {
  const rows = await db
    .delete(iamWorkerRuns)
    .where(
      and(
        eq(iamWorkerRuns.workerId, workerId),
        lt(iamWorkerRuns.startedAt, before),
      ),
    )
    .returning({ id: iamWorkerRuns.id })
  return rows.length
}
