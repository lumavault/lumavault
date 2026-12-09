import type { DbOrTx } from '#/db/index.js'
import { iamAuditEvents } from '#/db/schemas/iam.js'

import type { AuditEvent, NewAuditEvent } from './types.js'

/** Writes one audit row. Pass the action's tx so the row commits or rolls back with it. */
export async function createAuditEvent(
  db: DbOrTx,
  event: NewAuditEvent,
): Promise<AuditEvent> {
  const [row] = await db.insert(iamAuditEvents).values(event).returning()
  return row!
}
