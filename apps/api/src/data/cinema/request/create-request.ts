import type {
  RequestModeValue,
  RequestPriorityValue,
} from '#/data/cinema/download-job/types.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaRequests } from '#/db/schemas/cinema/requests.js'
import { and, eq, gt } from 'drizzle-orm'

import type { RequestOriginValue } from './types.js'

/**
 * Records a viewer's request for a job's title. Asking again keeps one row, raises its
 * priority when the new one is higher, makes it Play now when the new one is, and turns an automatic row into a viewer row when the
 * viewer now asks themselves. A viewer row never goes back to automatic.
 */
export async function createOrRaiseRequest(
  db: DbOrTx,
  input: {
    userId: string
    jobId: string
    priority: RequestPriorityValue
    mode: RequestModeValue
    origin: RequestOriginValue
  },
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
  const sameRow = and(eq(t.userId, input.userId), eq(t.jobId, input.jobId))
  if (input.origin === 'viewer') {
    await db
      .update(t)
      .set({ origin: 'viewer' })
      .where(and(sameRow, eq(t.origin, 'automatic')))
  }
  if (input.mode === 'asap') {
    await db.update(t).set({ mode: 'asap' }).where(sameRow)
  }
  await db
    .update(t)
    .set({ priority: input.priority })
    .where(and(sameRow, gt(t.priority, input.priority)))
}
