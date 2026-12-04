import type { DbOrTx } from '#/db/index.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaDownloadJobEvents } from '#/db/schemas/cinema/requests.js'
import { asc, eq } from 'drizzle-orm'

import type { DownloadJobEventItem } from './types.js'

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
