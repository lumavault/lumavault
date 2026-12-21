import {
  keysetBeforeTz,
  keysetOrderDesc,
  likeContains,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { organization } from '#/db/schemas/auth.js'
import { iamAuditEvents } from '#/db/schemas/iam.js'
import { and, asc, eq, gte, ilike, lt, or } from 'drizzle-orm'

import type {
  AuditAction,
  AuditEvent,
  AuditEventFilter,
  AuditEventListItem,
} from './types.js'

/** Audit rows oldest first, optionally only one action. */
export async function getAuditEvents(
  db: DbOrTx,
  filter: { action?: AuditAction } = {},
): Promise<AuditEvent[]> {
  return db
    .select()
    .from(iamAuditEvents)
    .where(filter.action ? eq(iamAuditEvents.action, filter.action) : undefined)
    .orderBy(asc(iamAuditEvents.createdAt), asc(iamAuditEvents.id))
}

/** One page of audit rows, newest first, with each row's household name. */
export async function getAuditEventPage(
  db: DbOrTx,
  page: AuditEventFilter & { after?: PageCursor; limit: number },
): Promise<AuditEventListItem[]> {
  const t = iamAuditEvents
  const pattern = page.query ? likeContains(page.query) : undefined
  return db
    .select({ event: t, household: { name: organization.name } })
    .from(t)
    .leftJoin(organization, eq(organization.id, t.householdId))
    .where(
      and(
        pattern
          ? or(ilike(t.actorEmail, pattern), ilike(organization.name, pattern))
          : undefined,
        page.householdId ? eq(t.householdId, page.householdId) : undefined,
        page.action ? eq(t.action, page.action) : undefined,
        page.since ? gte(t.createdAt, page.since) : undefined,
        page.until ? lt(t.createdAt, page.until) : undefined,
        page.after ? keysetBeforeTz(t.createdAt, t.id, page.after) : undefined,
      ),
    )
    .orderBy(...keysetOrderDesc(t.createdAt, t.id))
    .limit(page.limit)
    .catch(noRowsOnBadUuid)
}
