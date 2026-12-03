import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq, isNull } from 'drizzle-orm'

/**
 * Expected size of every downloading job that has no stored file yet. A job counts the total
 * the downloader reported, else its chosen candidate's advertised size (the Play now race
 * winner, else the candidate it is trying), else zero.
 */
export async function getDownloadJobInFlightBytes(db: DbOrTx): Promise<bigint> {
  const t = cinemaDownloadJobs
  const rows = await db
    .select({
      totalBytes: t.totalBytes,
      candidates: t.candidates,
      attempts: t.attempts,
      raceWinner: t.raceWinner,
    })
    .from(t)
    .where(and(eq(t.status, 'downloading'), isNull(t.mediaFileId)))
  let total = 0n
  for (const row of rows) {
    const candidate = row.candidates?.[row.raceWinner ?? row.attempts]
    total += row.totalBytes ?? BigInt(candidate?.sizeBytes ?? 0)
  }
  return total
}
