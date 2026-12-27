import {
  keysetBeforeTz,
  keysetOrderDesc,
  likeContains,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { user } from '#/db/schemas/auth.js'
import { iamWorkerRuns } from '#/db/schemas/iam.js'
import {
  and,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  max,
  or,
} from 'drizzle-orm'

import type {
  WorkerRunFilter,
  WorkerRunHealth,
  WorkerRunListItem,
  WorkerRunRow,
} from './types.js'

/** Each worker's most recent run, keyed by worker id. Workers with no kept runs are absent. */
export async function getLatestWorkerRuns(
  db: DbOrTx,
): Promise<Map<string, WorkerRunRow>> {
  const rows = await db
    .selectDistinctOn([iamWorkerRuns.workerId])
    .from(iamWorkerRuns)
    .orderBy(iamWorkerRuns.workerId, desc(iamWorkerRuns.startedAt))
  return new Map(rows.map((r) => [r.workerId, r]))
}

/** Each worker's last success and failures since then, keyed by worker id. */
export async function getWorkerRunHealth(
  db: DbOrTx,
): Promise<Map<string, WorkerRunHealth>> {
  const lastSuccess = db
    .select({
      workerId: iamWorkerRuns.workerId,
      at: max(iamWorkerRuns.startedAt).as('last_success_at'),
    })
    .from(iamWorkerRuns)
    .where(eq(iamWorkerRuns.status, 'succeeded'))
    .groupBy(iamWorkerRuns.workerId)
    .as('last_success')

  const [successes, failures] = await Promise.all([
    db.select().from(lastSuccess),
    db
      .select({ workerId: iamWorkerRuns.workerId, failures: count() })
      .from(iamWorkerRuns)
      .leftJoin(lastSuccess, eq(lastSuccess.workerId, iamWorkerRuns.workerId))
      .where(
        and(
          eq(iamWorkerRuns.status, 'failed'),
          or(
            isNull(lastSuccess.at),
            gt(iamWorkerRuns.startedAt, lastSuccess.at),
          ),
        ),
      )
      .groupBy(iamWorkerRuns.workerId),
  ])

  const health = new Map<string, WorkerRunHealth>()
  for (const s of successes) {
    health.set(s.workerId, { lastSuccessAt: s.at, consecutiveFailures: 0 })
  }
  for (const f of failures) {
    const prev = health.get(f.workerId)
    health.set(f.workerId, {
      lastSuccessAt: prev?.lastSuccessAt ?? null,
      consecutiveFailures: f.failures,
    })
  }
  return health
}

/** One page of kept worker runs, newest first, with the email of whoever started each manual run. */
export async function getWorkerRunPage(
  db: DbOrTx,
  page: WorkerRunFilter & { after?: PageCursor; limit: number },
): Promise<WorkerRunListItem[]> {
  const t = iamWorkerRuns
  const pattern = page.query ? likeContains(page.query) : undefined
  return db
    .select({ run: t, actor: { email: user.email } })
    .from(t)
    .leftJoin(user, eq(user.id, t.actorUserId))
    .where(
      and(
        page.workerId ? eq(t.workerId, page.workerId) : undefined,
        pattern
          ? or(
              ilike(t.workerId, pattern),
              ilike(t.summary, pattern),
              page.queryWorkerIds?.length
                ? inArray(t.workerId, page.queryWorkerIds)
                : undefined,
            )
          : undefined,
        page.status ? eq(t.status, page.status) : undefined,
        page.since ? gte(t.startedAt, page.since) : undefined,
        page.until ? lt(t.startedAt, page.until) : undefined,
        page.after ? keysetBeforeTz(t.startedAt, t.id, page.after) : undefined,
      ),
    )
    .orderBy(...keysetOrderDesc(t.startedAt, t.id))
    .limit(page.limit)
    .catch(noRowsOnBadUuid)
}
