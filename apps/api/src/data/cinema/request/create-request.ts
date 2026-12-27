import { slowerModes } from '#/data/cinema/download-job/modes.js'
import type {
  RequestModeValue,
  RequestPriorityValue,
} from '#/data/cinema/download-job/types.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaRequests } from '#/db/schemas/cinema/requests.js'
import { and, eq, gt, inArray } from 'drizzle-orm'

/**
 * Records a viewer's request for a job's title. Asking again keeps one row and raises its
 * priority and mode when the new one is higher or faster. A request the viewer makes themselves
 * turns an auto-queued row into their own; an auto-queued one never relabels their own.
 */
export async function createOrRaiseRequest(
  db: DbOrTx,
  input: {
    userId: string
    jobId: string
    priority: RequestPriorityValue
    mode: RequestModeValue
    autoQueued: boolean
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
  if (!input.autoQueued) {
    await db
      .update(t)
      .set({ autoQueued: false })
      .where(and(sameRow, eq(t.autoQueued, true)))
  }
}
