import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq, isNull } from 'drizzle-orm'

/** Records that the candidate sweep asked sources for a queued job with no candidates. */
export async function setDownloadJobLastChecked(
  db: DbOrTx,
  jobId: string,
  at: Date,
): Promise<void> {
  const t = cinemaDownloadJobs
  await db
    .update(t)
    .set({ lastCheckedAt: at })
    .where(and(eq(t.id, jobId), eq(t.status, 'queued'), isNull(t.candidates)))
}
