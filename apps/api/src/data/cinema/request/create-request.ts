import type { RequestPriorityValue } from '#/data/cinema/download-job/types.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaRequests } from '#/db/schemas/cinema/requests.js'
import { and, eq, gt } from 'drizzle-orm'

/**
 * Records that a viewer asked for a job's title at a priority. Asking again keeps one row
 * and raises its priority when the new one is higher.
 */
export async function createOrRaiseRequest(
  db: DbOrTx,
  input: { userId: string; jobId: string; priority: RequestPriorityValue },
): Promise<void> {
  const t = cinemaRequests
  const [created] = await db
    .insert(t)
    .values(input)
    .onConflictDoNothing({ target: [t.userId, t.jobId] })
    .returning({ id: t.id })
  if (created) {
    return
  }
  await db
    .update(t)
    .set({ priority: input.priority })
    .where(
      and(
        eq(t.userId, input.userId),
        eq(t.jobId, input.jobId),
        gt(t.priority, input.priority),
      ),
    )
}
