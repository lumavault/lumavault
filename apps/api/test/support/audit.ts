import { getAuditEvents } from '#/data/iam/audit-event/get-audit-event.js'
import type { AuditAction, AuditEvent } from '#/data/iam/audit-event/types.js'
import type { DbOrTx } from '#/db/index.js'

/** The audit rows for action that fn wrote. fn should catch its own expected errors. */
export async function auditDuring(
  db: DbOrTx,
  action: AuditAction,
  fn: () => Promise<unknown>,
): Promise<AuditEvent[]> {
  const seen = new Set((await getAuditEvents(db, { action })).map((r) => r.id))
  await fn()
  return (await getAuditEvents(db, { action })).filter((r) => !seen.has(r.id))
}
