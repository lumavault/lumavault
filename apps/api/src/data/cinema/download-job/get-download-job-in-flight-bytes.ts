import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq, isNull } from 'drizzle-orm'

import type { DownloadJobRow } from './types.js'

type EstimateFields = Pick<
  DownloadJobRow,
  'totalBytes' | 'candidates' | 'attempts' | 'raceWinner'
>

/**
 * Expected size of every downloading job that has no stored file yet, each counted as
 * getDownloadJobEstimateBytes reports it plus the copy tickets it was granted.
 */
export async function getDownloadJobInFlightBytes(db: DbOrTx): Promise<bigint> {
  const t = cinemaDownloadJobs
  const rows = await db
    .select({
      totalBytes: t.totalBytes,
      candidates: t.candidates,
      attempts: t.attempts,
      raceWinner: t.raceWinner,
      copyTicketBytes: t.copyTicketBytes,
    })
    .from(t)
    .where(and(eq(t.status, 'downloading'), isNull(t.mediaFileId)))
  let total = 0n
  for (const row of rows) {
    total += getDownloadJobEstimateBytes(row) + row.copyTicketBytes
  }
  return total
}

/**
 * One job's expected size: the total the downloader reported, else its chosen candidate's
 * advertised size (the Play now race winner, else the candidate it is trying), else zero.
 */
export function getDownloadJobEstimateBytes(row: EstimateFields): bigint {
  const candidate = row.candidates?.[row.raceWinner ?? row.attempts]
  return row.totalBytes ?? BigInt(candidate?.sizeBytes ?? 0)
}
