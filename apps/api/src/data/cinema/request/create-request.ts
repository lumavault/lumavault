import { slowerModes } from '#/data/cinema/download-job/modes.js'
import type {
  RequestModeValue,
  RequestPriorityValue,
} from '#/data/cinema/download-job/types.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaRequests } from '#/db/schemas/cinema/requests.js'
import { and, eq, gt, inArray } from 'drizzle-orm'

import type { RequestOriginValue } from './types.js'

/**
 * Records a viewer's request for a job's title. Asking again keeps one row, raises its
 * priority and mode when the new one is higher or faster, and turns an automatic row into a
 * viewer row when the viewer now asks themselves. A viewer row never goes back to automatic.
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
  const slower = slowerModes(input.mode)
  if (slower.length > 0) {
    await db
      .update(t)
      .set({ mode: input.mode })
      .where(and(sameRow, inArray(t.mode, slower)))
  }
  await db
    .update(t)
    .set({ priority: input.priority })
    .where(and(sameRow, gt(t.priority, input.priority)))
}
