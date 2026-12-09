import type { DbOrTx } from '#/db/index.js'
import { iamAuditEvents } from '#/db/schemas/iam.js'
import { asc, eq } from 'drizzle-orm'

import type { AuditAction, AuditEvent } from './types.js'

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
