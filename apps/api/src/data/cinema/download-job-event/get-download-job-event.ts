import { fromJson, type JsonValue } from '@bufbuild/protobuf'
import {
  CopyStartedEventSchema,
  FinishedEventSchema,
  type CopyKind,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { DbOrTx } from '#/db/index.js'
import { user } from '#/db/schemas/auth.js'
import { cinemaDownloadJobEvents } from '#/db/schemas/cinema/requests.js'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'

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

/** The media file named by one job's latest finished event, or null when it never finished. */
export async function getFinishedMediaFileId(
  db: DbOrTx,
  jobId: string,
): Promise<string | null> {
  const t = cinemaDownloadJobEvents
  const [row] = await db
    .select({ details: t.details })
    .from(t)
    .where(and(eq(t.jobId, jobId), eq(t.kind, 'finished')))
    .orderBy(desc(t.occurredAt), desc(t.id))
    .limit(1)
  if (!row) {
    return null
  }
  const finished = fromJson(FinishedEventSchema, row.details as JsonValue, {
    ignoreUnknownFields: true,
  })
  return finished.mediaFileId || null
}

/** The copy kind named by one job's latest copy started event, or null when it has none. */
export async function getLatestCopyStartedKind(
  db: DbOrTx,
  jobId: string,
): Promise<CopyKind | null> {
  const t = cinemaDownloadJobEvents
  const [row] = await db
    .select({ details: t.details })
    .from(t)
    .where(and(eq(t.jobId, jobId), eq(t.kind, 'copy_started')))
    .orderBy(desc(t.occurredAt), desc(t.id))
    .limit(1)
  if (!row) {
    return null
  }
  return fromJson(CopyStartedEventSchema, row.details as JsonValue, {
    ignoreUnknownFields: true,
  }).kind
}

/**
 * The name of who cancelled each of the given jobs, by job ID. A job with no cancelled event, or
 * whose canceller's account is gone, is left out.
 */
export async function getDownloadJobCancellerNames(
  db: DbOrTx,
  jobIds: string[],
): Promise<Map<string, string>> {
  if (jobIds.length === 0) {
    return new Map()
  }
  const t = cinemaDownloadJobEvents
  const rows = await db
    .selectDistinctOn([t.jobId], { jobId: t.jobId, name: user.name })
    .from(t)
    .innerJoin(user, eq(user.id, t.userId))
    .where(and(inArray(t.jobId, jobIds), eq(t.kind, 'cancelled')))
    .orderBy(t.jobId, desc(t.occurredAt), desc(t.id))
  return new Map(rows.map((row) => [row.jobId, row.name]))
}

/**
 * The names of the viewers who requested or joined each of the given jobs, by job ID, in the
 * order they first did. A job no viewer asked for, or whose viewers' accounts are all gone, is
 * left out.
 */
export async function getDownloadJobRequesterNames(
  db: DbOrTx,
  jobIds: string[],
): Promise<Map<string, string[]>> {
  if (jobIds.length === 0) {
    return new Map()
  }
  const t = cinemaDownloadJobEvents
  const rows = await db
    .select({ jobId: t.jobId, userId: user.id, name: user.name })
    .from(t)
    .innerJoin(user, eq(user.id, t.userId))
    .where(
      and(inArray(t.jobId, jobIds), inArray(t.kind, ['requested', 'joined'])),
    )
    .orderBy(asc(t.occurredAt), asc(t.id))
  // A viewer who asked more than once is named once.
  const byJob = new Map<string, Map<string, string>>()
  for (const row of rows) {
    const viewers = byJob.get(row.jobId) ?? new Map<string, string>()
    if (!viewers.has(row.userId)) {
      viewers.set(row.userId, row.name)
    }
    byJob.set(row.jobId, viewers)
  }
  return new Map(
    [...byJob].map(([jobId, viewers]) => [jobId, [...viewers.values()]]),
  )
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
