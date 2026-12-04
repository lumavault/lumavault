import type { DbOrTx } from '#/db/index.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaDownloadJobEvents } from '#/db/schemas/cinema/requests.js'
import { and, asc, eq, inArray } from 'drizzle-orm'

import type {
  DownloadJobEventItem,
  DownloadJobEventKindValue,
} from './types.js'

/** Lists one job's events, oldest first. */
export async function getDownloadJobEvents(
  db: DbOrTx,
  jobId: string,
): Promise<DownloadJobEventItem[]> {
  const t = cinemaDownloadJobEvents
  return db
    .select({ event: t, user: { name: user.name } })
    .from(t)
    .leftJoin(user, eq(user.id, t.userId))
    .where(eq(t.jobId, jobId))
    .orderBy(asc(t.occurredAt), asc(t.id))
}

/** Counts one account's events of the given kinds on one job. */
export async function countUserDownloadJobEvents(
  db: DbOrTx,
  jobId: string,
  userId: string,
  kinds: DownloadJobEventKindValue[],
): Promise<number> {
  const t = cinemaDownloadJobEvents
  return db.$count(
    t,
    and(eq(t.jobId, jobId), eq(t.userId, userId), inArray(t.kind, kinds)),
  )
}
